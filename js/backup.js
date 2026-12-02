/* backup.js — exportar/importar arquivo .json da PRÓPRIA conta: validação completa antes de tocar no banco, confirmação,
   importação transacional (uma chamada = uma transação) e conferência. O arquivo nunca carrega senha, token, chave do
   Supabase nem identidade: a propriedade dos dados vem sempre da sessão logada, nunca do arquivo. */
let PENDING = null, PENDING_MODE = 'merge', IMPMODE = 'merge';
function validateBackup(text) {
  if (typeof text !== 'string' || !text.trim()) return { err: 'o arquivo está vazio' };
  let o; try { o = JSON.parse(text); } catch (e) { return { err: 'o conteúdo não é um JSON válido (arquivo corrompido ou de outro tipo)' }; }
  if (!isO(o)) return { err: 'o JSON não tem a estrutura de um backup do FitTrack' };
  // identidade e credenciais não pertencem a um backup: recusa em vez de ignorar (evita importar dados "de outra conta")
  const FORBID = /^(user_?id|owner(_?id)?|account(_?id)?|email|password|senha|access_?token|refresh_?token|token|api_?key|apikey|secret|service_?role|supabase.*)$/i;
  const scan = (x, d) => { if (d > 8 || !x || typeof x !== 'object') return null; for (const k of Object.keys(x)) { if (FORBID.test(k)) return k; const r = scan(x[k], d + 1); if (r) return r; } return null; };
  const forb = scan(o, 0); if (forb) return { err: `o arquivo contém o campo "${forb}" (identificação de conta ou credencial), que não é permitido em backups do FitTrack` };
  if (o.schemaVersion !== undefined && !(Number.isInteger(o.schemaVersion) && o.schemaVersion >= 1 && o.schemaVersion <= SCHEMA_VERSION)) return { err: 'este backup é de uma versão mais nova do FitTrack' };
  // arquivo PARCIAL (ex.: as refeições de um dia): só pode ser adicionado, nunca substitui a conta. Listas e perfil podem faltar.
  if (o.importMode !== undefined && o.importMode !== 'merge') return { err: '"importMode" inválido (use "merge" ou deixe o campo de fora)' };
  if (o.importMode === 'merge') {
    for (const k of ['workouts', 'workoutHistory', 'foods', 'meals', 'weightHistory', 'hydration', 'savedMeals']) if (o[k] === undefined) o[k] = [];
    if (o.profile === undefined) o.profile = { weight: 0, calorieGoal: 0, proteinGoal: 0 };
  }
  const LONG = x => typeof x === 'string' ? x.length > 300 : Array.isArray(x) ? x.some(LONG) : isO(x) ? Object.keys(x).some(k => k !== 'description' && k !== 'notes' && LONG(x[k])) : false;
  if (['workouts', 'foods', 'meals', 'weightHistory', 'hydration', 'savedMeals'].some(q => Array.isArray(o[q]) && LONG(o[q]))) return { err: 'o arquivo contém textos longos demais em nomes ou campos (limite de 300 caracteres)' };
  const PH = 'photos'; const phKeys = isO(o[PH]) ? o[PH] : {};
  if (o[PH] !== undefined) {
    if (!isO(o[PH])) return { err: '"photos" inválido' };
    const ks = Object.keys(o[PH]);
    if (ks.length > 200) return { err: 'fotos demais no arquivo (máximo 200)' };
    for (const k of ks) { if (!/^[A-Za-z0-9_-]{1,40}$/.test(k) || !Photos.validDataUrl(o[PH][k])) return { err: `foto "${String(k).slice(0, 20)}" inválida (só JPEG pequeno em base64)` }; }
  }
  const okPh = x => x.photo === undefined || x.photo === null || (typeof x.photo === 'string' && Object.prototype.hasOwnProperty.call(phKeys, x.photo));
  const p = o.profile;
  if (!isO(p) || !isN(p.weight) || !isN(p.calorieGoal) || !isN(p.proteinGoal)) return { err: '"profile" ausente ou inválido (peso e metas devem ser números)' };
  if (p.goalType !== undefined && !GOAL_TYPES.some(g => g[0] === p.goalType)) return { err: '"profile.goalType" inválido (use lose, maintain ou gain)' };
  if (p.targetWeight !== undefined && p.targetWeight !== null && !isN(p.targetWeight, .01)) return { err: '"profile.targetWeight" deve ser um número' };
  if (p.calorieAdjust !== undefined && !(typeof p.calorieAdjust === 'number' && isFinite(p.calorieAdjust) && Math.abs(p.calorieAdjust) <= 5000)) return { err: '"profile.calorieAdjust" deve ser um número entre -5000 e 5000' };
  if (p.goalPresets !== undefined) {
    if (!isO(p.goalPresets)) return { err: '"profile.goalPresets" inválido' };
    for (const [gk, gv] of Object.entries(p.goalPresets)) if (!GOAL_TYPES.some(g => g[0] === gk) || !isO(gv) || Object.keys(gv).some(k => !['cal', 'prot', 'carb', 'fat'].includes(k) || !isN(gv[k]))) return { err: `"profile.goalPresets.${gk}" inválido` };
  }
  for (const k of ['fatGoal', 'carbGoal', 'carbGoalMin', 'carbGoalMax', 'waterGoalMl']) if (p[k] !== undefined && !isN(p[k])) return { err: `"profile.${k}" deve ser um número` };
  for (const k of ['workouts', 'workoutHistory', 'foods', 'meals', 'weightHistory']) if (!Array.isArray(o[k])) return { err: `"${k}" ausente ou não é uma lista` };
  const bad = (k, i, m) => ({ err: `${k}[${i}]: ${m}` }), dup = a => new Set(a.map(x => x.id)).size !== a.length;
  const macros = f => isN(f.calories) && isN(f.protein) && (f.carbs === undefined || isN(f.carbs)) && (f.fat === undefined || isN(f.fat));
  const mealFood = f => isO(f) && hasId(f) && typeof f.name === 'string' && (typeof f.quantity === 'string' || isN(f.quantity)) && macros(f);
  // biblioteca: formato novo (portion + unit) ou antigo (quantity); a migração converte
  const libFood = f => isO(f) && hasId(f) && typeof f.name === 'string' && macros(f) && ((isN(f.portion, 1e-9) && typeof f.unit === 'string') || typeof f.quantity === 'string' || isN(f.quantity));
  // treinos: aceita campos antigos (reps, load, rest, repsMin, repsMax) — a migração remove
  for (const [i, w] of o.workouts.entries()) {
    if (!isO(w) || !hasId(w) || typeof w.name !== 'string' || !Array.isArray(w.exercises) || (w.days !== undefined && !(Array.isArray(w.days) && w.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)))) return bad('workouts', i, 'treino inválido');
    for (const [j, e] of w.exercises.entries()) if (!isO(e) || !hasId(e) || typeof e.name !== 'string' || !isN(e.sets) || (e.description != null && typeof e.description !== 'string') || (e.muscleGroup != null && typeof e.muscleGroup !== 'string')) return bad('workouts', i, `exercício ${j + 1} inválido`);
  }
  for (const [i, h] of o.workoutHistory.entries()) {
    if (!isO(h) || !hasId(h) || !isD(h.date) || typeof h.workoutName !== 'string' || !Array.isArray(h.exercises) || (h.notes !== undefined && typeof h.notes !== 'string')) return bad('workoutHistory', i, 'sessão inválida (data, nome ou exercícios)');
    for (const [j, e] of h.exercises.entries()) if (!isO(e) || typeof e.exerciseName !== 'string' || !Array.isArray(e.sets) || (e.note !== undefined && typeof e.note !== 'string') || !e.sets.every(s => isO(s) && isN(s.setNumber) && isN(s.load) && isN(s.reps) && typeof s.completed === 'boolean')) return bad('workoutHistory', i, `exercício ${j + 1} inválido`);
  }
  for (const [i, f] of o.foods.entries()) if (!libFood(f) || !okPh(f)) return bad('foods', i, 'alimento da biblioteca inválido');
  for (const [i, m] of o.meals.entries()) if (!isO(m) || !hasId(m) || !isD(m.date) || !MEALS.some(x => x[0] === m.mealType) || !isN(m.calories) || !isN(m.protein) || !Array.isArray(m.foods) || !m.foods.every(f => mealFood(f) && okPh(f)) || !okPh(m)) return bad('meals', i, 'refeição inválida (data, tipo, totais ou alimentos)');
  for (const [i, w] of o.weightHistory.entries()) if (!isO(w) || !hasId(w) || !isD(w.date) || !isN(w.weight, .01)) return bad('weightHistory', i, 'registro de peso inválido (data ou peso)');
  if (o.savedMeals !== undefined) {
    if (!Array.isArray(o.savedMeals)) return { err: '"savedMeals" não é uma lista' };
    const MC = new Set(MEAL_CATS.map(c => c[0]));
    for (const [i, m] of o.savedMeals.entries()) {
      if (!isO(m) || !hasId(m) || typeof m.name !== 'string' || !m.name.trim() || !MC.has(m.category) || !Array.isArray(m.items) || !okPh(m) || (m.favorite !== undefined && typeof m.favorite !== 'boolean')) return bad('savedMeals', i, 'refeição salva inválida');
      for (const [j, it] of m.items.entries()) if (!isO(it) || !hasId(it) || typeof it.name !== 'string' || !isN(it.amount, 1e-9) || typeof it.unit !== 'string' || !isN(it.calories) || !isN(it.protein) || !isN(it.carbs || 0) || !isN(it.fat || 0)) return bad('savedMeals', i, `item ${j + 1} inválido`);
    }
    if (dup(o.savedMeals) || dup(o.savedMeals.flatMap(m => m.items))) return { err: 'há refeições salvas com IDs repetidos' };
  }
  if (o.hydration !== undefined) {
    if (!Array.isArray(o.hydration)) return { err: '"hydration" não é uma lista' };
    for (const [i, h] of o.hydration.entries()) if (!isO(h) || !hasId(h) || !isD(h.date) || typeof h.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(h.time) || !isN(h.amount, 1)) return bad('hydration', i, 'registro de água inválido (data, horário ou quantidade)');
    if (dup(o.hydration)) return { err: 'há registros com IDs repetidos' };
  }
  if (['workouts', 'workoutHistory', 'foods', 'meals', 'weightHistory'].some(k => dup(o[k])) || dup(o.meals.flatMap(m => m.foods))) return { err: 'há registros com IDs repetidos' };
  return { data: o };
}

/* troca as chaves de foto do arquivo (p1, p2…) pelos caminhos novos no Storage */
function remapPhotos(o, mp) {
  const fix = x => { if (x && x.photo) { if (mp[x.photo]) x.photo = mp[x.photo]; else delete x.photo; } };
  (o.foods || []).forEach(fix); (o.savedMeals || []).forEach(fix); (o.meals || []).forEach(m => { fix(m); (m.foods || []).forEach(fix); });
}

/* ---------- importar ---------- */
function importFail(msg) {
  PENDING = null;
  modal(`${mTitle('Importação falhou')}<p class="sub">${esc(msg)}.</p><p class="sub" style="margin-top:8px">Seus dados atuais <b style="color:var(--ink)">não foram alterados</b>.</p><div class="row" style="margin-top:20px"><button class="btn" style="flex:1" data-act="close">Fechar</button></div>`);
  toast('Importação falhou. Dados atuais mantidos.');
}
function stageImport(text, src) {
  if (Store.mode !== 'personal') { importFail('a importação só está disponível dentro de uma conta'); return; }
  const r = validateBackup(text); if (r.err) { importFail(r.err); return; }
  const o = r.data, kv = (n, l) => `<div><b>${n}</b><span>${l}</span></div>`;
  const mode = o.importMode === 'merge' ? 'merge' : IMPMODE; PENDING = o; PENDING_MODE = mode;
  if (mode === 'merge') {
    const dts = [...new Set(o.meals.map(m => m.date))].sort(), br = d => d.slice(8, 10) + '/' + d.slice(5, 7);
    const days = !dts.length ? '' : dts.length === 1 ? ` (dia ${br(dts[0])})` : ` (de ${br(dts[0])} a ${br(dts[dts.length - 1])})`;
    const kcal = Math.round(o.meals.reduce((s, m) => s + m.calories, 0)), prot = Math.round(o.meals.reduce((s, m) => s + m.protein, 0));
    const cells = [[o.meals.length, 'refeições' + days], [o.meals.length ? kcal : 0, 'kcal nas refeições'], [o.meals.length ? prot : 0, 'g de proteína'], [o.foods.length, 'alimentos'], [o.workoutHistory.length, 'sessões'], [o.workouts.length, 'treinos'], [o.weightHistory.length, 'pesos'], [(o.hydration || []).length, 'registros de água'], [(o.savedMeals || []).length, 'refeições salvas']].filter(c => c[0] > 0);
    modal(`${mTitle('Adicionar à sua conta?')}<p class="sub">O conteúdo de “${esc(src)}” será <b style="color:var(--ink)">acrescentado</b> à conta ${esc(Boot.email)}. Nada do que você já tem é apagado ou alterado. Se algum registro já tiver sido importado antes, ele é ignorado (não duplica).</p><div class="kv">${cells.map(c => kv(c[0], c[1])).join('')}</div><div class="row" style="margin-top:20px;gap:10px"><button class="btn s" style="flex:1" data-act="impcancel">Cancelar</button><button class="btn" style="flex:1" data-act="impgo">Adicionar</button></div>`);
    return;
  }
  modal(`${mTitle('Substituir os dados da conta?')}<p class="sub">Esta importação vai <b style="color:var(--ink)">substituir todos os dados da conta ${esc(Boot.email)}</b> pelo conteúdo de “${esc(src)}”. A troca é feita de uma vez só (tudo ou nada). Não dá para desfazer; exporte um backup antes se quiser guardar os dados atuais.</p><div class="kv">${kv(o.workouts.length, 'treinos')}${kv(o.workoutHistory.length, 'sessões')}${kv(o.meals.length, 'refeições')}${kv(o.foods.length, 'alimentos')}${kv(o.weightHistory.length, 'pesos')}${kv((o.hydration || []).length, 'registros de água')}</div><div class="row" style="margin-top:20px;gap:10px"><button class="btn s" style="flex:1" data-act="impcancel">Cancelar</button><button class="btn r" style="flex:1" data-act="impgo">Substituir dados</button></div>`);
}
const fi = document.createElement('input'); fi.type = 'file'; fi.accept = '.json,application/json'; fi.style.display = 'none'; document.body.append(fi);
fi.addEventListener('change', async () => {
  const f = fi.files && fi.files[0]; if (!f) return;
  if (!f.size) { fi.value = ''; importFail('o arquivo está vazio'); return; }
  if (f.size > 80 * 1024 * 1024) { fi.value = ''; importFail('o arquivo é grande demais para ser um backup do FitTrack'); return; }
  let t; try { t = await f.text(); } catch (e) { fi.value = ''; importFail('não foi possível ler o arquivo'); return; }
  fi.value = ''; stageImport(t, f.name);
});
const IMPDESC = { merge: 'Acrescenta o que está no arquivo ao que você já tem. Nada é apagado, e importar o mesmo arquivo de novo não duplica.', replace: 'Apaga tudo o que está na conta e coloca o conteúdo do arquivo. Use para restaurar um backup completo.' };
on('imp', () => { IMPMODE = 'merge'; modal(`${mTitle('Importar dados')}<p class="sub" style="margin-bottom:14px">Escolha um arquivo .json do FitTrack. Nada é alterado antes da sua confirmação.</p><div class="seg full" role="radiogroup" aria-label="Como importar"><button role="radio" aria-checked="true" data-act="impmode" data-v="merge">Adicionar</button><button role="radio" aria-checked="false" data-act="impmode" data-v="replace">Substituir tudo</button></div><p class="sub" id="impdesc" style="margin:10px 0 14px">${IMPDESC.merge}</p><button class="btn w" data-act="pick">Selecionar arquivo .json</button><label for="tx" style="margin-top:16px">Ou cole o conteúdo do arquivo</label><textarea id="tx" style="width:100%;height:120px;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:12px;color:var(--ink);font:12px monospace"></textarea>${foot('impok', 'Verificar e importar')}`); });
on('impmode', (b, v) => {
  IMPMODE = v === 'replace' ? 'replace' : 'merge';
  document.querySelectorAll('[data-act="impmode"]').forEach(x => x.setAttribute('aria-checked', String(x.dataset.v === IMPMODE)));
  const d = $('#impdesc'); if (d) d.textContent = IMPDESC[IMPMODE];
});
on('pick', () => fi.click());
on('impok', () => stageImport($('#tx').value, 'texto colado'));
on('impcancel', () => { PENDING = null; closeModal(); });
on('impgo', async () => {
  const o = PENDING, mode = PENDING_MODE; PENDING = null;
  if (!o) { closeModal(); return; }
  if (Store.mode !== 'personal') { closeModal(); return; }
  const ep = Store.epoch, before = { meals: DB.meals.length, foods: DB.foods.length, sessions: DB.workoutHistory.length, weights: DB.weightHistory.length, water: (DB.hydration || []).length, saved: (DB.savedMeals || []).length, workouts: DB.workouts.length };
  modal(`${mTitle(mode === 'merge' ? 'Adicionando' : 'Importando')}<div class="gload" role="status" aria-live="polite">${spin}<p>Gravando na sua conta…</p></div>`);
  Store._busy(1);
  let made = [];
  try {
    delete o.importMode;
    migrate(o);
    const oldRefs = [...Photos.usedRefs(DB)];
    // fotos do arquivo viram fotos NOVAS desta conta (pasta própria); se algo falhar, elas são removidas e nada muda
    const keys = Object.keys(o.photos || {});
    if (keys.length) { const mp = await Photos.importMap(o.photos); made = Object.values(mp); remapPhotos(o, mp); }
    delete o.photos;
    let res; try { res = await CloudRepo.importBackup(o, mode); } catch (e) { try { await Photos.remove(made); } catch (_) { } made = []; throw e; }
    if (ep !== Store.epoch) return;
    const sent = made; made = [];
    const want = Legacy.counts(o), diff = Object.keys(want).filter(k => Number(res[k] || 0) !== want[k]);
    await Store.reload();
    // substituir: fotos da conta que o arquivo não usa mais saem do armazenamento.
    // adicionar: fotos enviadas para registros que já existiam (ignorados) ficam sem uso e também saem.
    await Photos.release(mode === 'replace' ? oldRefs : sent, DB);
    if (diff.length) { importFail('o banco confirmou menos itens que o arquivo (' + diff.join(', ') + '). Confira seus dados'); return; }
    closeModal();
    if (mode === 'replace') { toast('Backup importado com sucesso'); return; }
    const add = [[DB.meals.length - before.meals, 'refeição', 'refeições'], [DB.foods.length - before.foods, 'alimento', 'alimentos'], [DB.workoutHistory.length - before.sessions, 'sessão', 'sessões'], [DB.workouts.length - before.workouts, 'treino', 'treinos'], [DB.weightHistory.length - before.weights, 'peso', 'pesos'], [(DB.hydration || []).length - before.water, 'registro de água', 'registros de água'], [(DB.savedMeals || []).length - before.saved, 'refeição salva', 'refeições salvas']].filter(a => a[0] > 0);
    toast(add.length ? 'Adicionado: ' + add.map(a => a[0] + ' ' + (a[0] === 1 ? a[1] : a[2])).join(', ') : 'Nada novo: esse arquivo já estava na conta', 5000);
  } catch (e) {
    if (ep !== Store.epoch) return;
    // se a resposta se perdeu, o banco pode ter gravado: relê para a tela refletir a verdade
    try { if (made.length) await Photos.remove(made); } catch (_) { }
    await Store.reload();
    importFail((e.message || 'não foi possível gravar') + (e.kind === 'network' ? ' Se a conexão caiu no meio, os dados mostrados agora são os que estão na conta' : ''));
  } finally { Store._busy(-1); }
});

/* ---------- exportar ---------- */
function fallbackExport(text, msg) {
  modal(`${mTitle('Exportar dados', 0)}<p class="sub" style="margin-bottom:12px">${msg}</p><textarea id="tx" readonly style="width:100%;height:200px;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:12px;color:var(--ink);font:12px monospace">${esc(text)}</textarea>${foot('cp', 'Copiar')}`);
}
/* entrega um texto como arquivo (Claude/Artifact, download comum ou caixa de cópia) */
async function saveFile(name, text) {
  const plat = !!(window.claude && window.claude.use);
  let dl = null; try { if (plat) dl = await window.claude.use('downloads'); } catch (e) { }
  if (dl) { // dentro do Claude (Artifact): capacidade de download da plataforma
    try { await dl.save({ filename: name, data: text }); toast('Arquivo salvo: ' + name); }
    catch (e) { e && e.code === 'declined' ? toast('Download cancelado') : fallbackExport(text, 'O download automático não está disponível agora. Copie o conteúdo e salve em um arquivo .json.'); }
    return;
  }
  if (plat) { fallbackExport(text, 'O download automático não está disponível neste ambiente. Copie o conteúdo e salve em um arquivo .json.'); return; }
  try { // site comum (GitHub Pages ou arquivo local): link de download
    const u = URL.createObjectURL(new Blob([text], { type: 'application/json' })), a = document.createElement('a');
    a.href = u; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
    toast('Arquivo gerado: ' + name);
  } catch (e) { fallbackExport(text, 'Não foi possível gerar o arquivo. Copie o conteúdo e salve em um arquivo .json.'); }
}
/* O backup contém SÓ os dados do app (nada de senha, token, e-mail ou chave). */
async function exportBackup() {
  if (Store.mode !== 'personal' || !DB) { toast('Entre na sua conta para exportar seus dados.'); return; }
  const doc = clone(DB), refs = [...Photos.usedRefs(doc)], ep = Store.epoch;
  let skipped = 0;
  if (refs.length) {
    modal(`${mTitle('Exportar dados')}<div class="gload" role="status" aria-live="polite">${spin}<p>Preparando ${refs.length} foto${refs.length === 1 ? '' : 's'}…</p></div>`);
    Store._busy(1);
    try {
      const r = await Photos.exportMap(refs); skipped = r.skipped;
      if (ep !== Store.epoch) return;
      // chaves neutras (p1, p2…): o arquivo não carrega caminhos da conta
      const key = {}; let n = 0; Object.keys(r.map).forEach(ref => { key[ref] = 'p' + (++n); });
      const fix = x => { if (x && x.photo) { if (key[x.photo]) x.photo = key[x.photo]; else delete x.photo; } };
      (doc.foods || []).forEach(fix); (doc.savedMeals || []).forEach(fix); (doc.meals || []).forEach(m => { fix(m); (m.foods || []).forEach(fix); });
      doc.photos = Object.fromEntries(Object.entries(r.map).map(([ref, v]) => [key[ref], v]));
    } finally { Store._busy(-1); }
    closeModal();
  }
  await saveFile(`fittrack-backup-${iso(new Date())}.json`, JSON.stringify({ app: 'FitTrack', exportedAt: new Date().toISOString(), ...doc }, null, 2));
  if (skipped) toast(`${skipped} foto${skipped === 1 ? '' : 's'} não pôde${skipped === 1 ? '' : 'm'} ser incluída${skipped === 1 ? '' : 's'} no backup.`, 6000);
}
on('exp', () => exportBackup());
on('cp', () => { $('#tx').select(); try { navigator.clipboard.writeText($('#tx').value); } catch (x) { } toast('Dados copiados'); });
