/* Importar JSON em modo "Adicionar" (merge): não apaga nada, não duplica, arquivo parcial nunca substitui, fotos entram. Conferido no Postgres real. */
const L = require('./lib'); const { ok, txt, T, open, click, nav, waitIdle, today } = L;
const sql = q => T.sql(q);
(async () => {
  const b = await L.chromium.launch(); await T.reset(); await T.flags({ requireConfirm: false });
  const { ctx, p } = await open(b);
  await L.signupAndLogin(p, 'dan@teste.invalid');
  const uid = (await sql("select id from auth.users where email='dan@teste.invalid'"))[0].id;
  const q1 = async q => { const r = await sql(q); return r[0] ? Object.values(r[0])[0] : null; };
  const cnt = async t => Number(await q1(`select count(*) from public.${t} where user_id='${uid}'`));
  const idle = async () => { await p.waitForFunction(() => !document.body.classList.contains('busy') && !document.querySelector('#ov.open'), null, { timeout: 8000 }); await p.waitForTimeout(250); };
  const open_ = async (mode, text) => { await nav(p, 'config'); await click(p, 'imp'); if (mode) await click(p, 'impmode', mode); await p.fill('#tx', text); await click(p, 'impok'); };

  // ---- base: conta com dados (importada em modo substituir, como um backup completo)
  const base = { schemaVersion: 3, profile: { weight: 74, calorieGoal: 3200, proteinGoal: 160, carbGoal: 400, fatGoal: 70, waterGoalMl: 3200 },
    workouts: [], workoutHistory: [], weightHistory: [{ id: 'w1', date: today(), weight: 74 }], hydration: [{ id: 'h1', date: today(), time: '08:00', amount: 500 }],
    foods: [{ id: 'f-ovo', name: 'Ovo', portion: 50, unit: 'g', calories: 72, protein: 6.3, carbs: 0.4, fat: 4.8 }],
    meals: [{ id: 'm-base', date: today(), mealType: 'cafe', calories: 144, protein: 12.6, foods: [{ id: 'i-base', name: 'Ovo', quantity: '100 g', calories: 144, protein: 12.6, carbs: 0.8, fat: 9.6 }] }] };
  await open_('replace', JSON.stringify(base)); await click(p, 'impgo'); await idle();
  ok('T20 base: conta com 1 refeição, 1 alimento, 1 água, 1 peso', await cnt('meals') === 1 && await cnt('foods') === 1 && await cnt('hydration') === 1 && await cnt('weight_history') === 1);

  // ---- padrão da tela é ADICIONAR (o modo seguro)
  await nav(p, 'config'); await click(p, 'imp');
  ok('T20 o padrão da tela é "Adicionar" (não apaga)', await p.evaluate(() => document.querySelector('[data-act="impmode"][data-v="merge"]').getAttribute('aria-checked') === 'true' && document.querySelector('[data-act="impmode"][data-v="replace"]').getAttribute('aria-checked') === 'false'));
  await click(p, 'impmode', 'replace');
  ok('T20 trocar para "Substituir tudo" muda a explicação', /Apaga tudo/.test(await txt(p, '#impdesc')));
  await click(p, 'impmode', 'merge'); ok('T20 e volta para "Adicionar"', /Nada é apagado/.test(await txt(p, '#impdesc')));
  await click(p, 'close');

  // ---- foto pequena (JPEG) para a refeição do dia
  const jpg = await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; const x = c.getContext('2d'); x.fillStyle = '#c33'; x.fillRect(0, 0, 64, 48); return c.toDataURL('image/jpeg', .7); });
  const day = { app: 'FitTrack', importMode: 'merge', schemaVersion: 3,
    foods: [{ id: 'f-frango', name: 'Frango grelhado', portion: 100, unit: 'g', calories: 165, protein: 31, carbs: 0, fat: 3.6 }],
    meals: [
      { id: 'm-dia-1', date: today(), mealType: 'almoco', calories: 650, protein: 52, photo: 'p1', foods: [
        { id: 'i-dia-1', name: 'Frango grelhado', quantity: '150 g', calories: 247.5, protein: 46.5, carbs: 0, fat: 5.4 },
        { id: 'i-dia-2', name: 'Arroz cozido', quantity: '180 g', calories: 230, protein: 4.5, carbs: 50, fat: 0.4 }] },
      { id: 'm-dia-2', date: today(), mealType: 'lanche', calories: 300, protein: 25, foods: [{ id: 'i-dia-3', name: 'Whey', quantity: '30 g', calories: 128, protein: 21, carbs: 5.6, fat: 2.4 }] }],
    photos: { p1: jpg } };
  const before = { m: await cnt('meals'), f: await cnt('foods'), w: await cnt('hydration'), g: await cnt('weight_history') };

  // ---- arquivo parcial (sem perfil, sem listas): confirmação de ADICIONAR, sem botão vermelho de substituir
  await open_(null, JSON.stringify(day));
  const sheet = await txt(p, '#sheet');
  ok('T20 arquivo parcial aceito sem perfil nem listas vazias', /Adicionar à sua conta/.test(sheet), sheet.slice(0, 200));
  ok('T20 confirmação mostra o que entra (2 refeições, kcal, proteína, alimento)', /2\s*refeições/.test(sheet) && /950/.test(sheet) && /77/.test(sheet) && /1\s*alimentos/.test(sheet), sheet);
  ok('T20 não aparece "Substituir dados"', !/Substituir dados/.test(sheet));
  await click(p, 'impcancel');
  ok('T20 cancelar não altera nada', await cnt('meals') === before.m);

  // ---- mesmo escolhendo "Substituir tudo" na tela, arquivo parcial só ADICIONA
  await open_('replace', JSON.stringify(day));
  ok('T20 arquivo parcial nunca substitui: mesmo com "Substituir" marcado só pede para adicionar', /Adicionar à sua conta/.test(await txt(p, '#sheet')) && !/Substituir os dados/.test(await txt(p, '#sheet')));
  await click(p, 'impgo'); await idle();
  ok('T20 adicionou 2 refeições, 3 itens e 1 alimento sem apagar nada', await cnt('meals') === before.m + 2 && await cnt('meal_items') === 4 && await cnt('foods') === before.f + 1);
  ok('T20 o que já existia continua (refeição base, ovo, água, peso, metas)', await q1(`select count(*) from public.meals where user_id='${uid}' and meal_type='cafe'`) === 1 && await cnt('hydration') === before.w && await cnt('weight_history') === before.g && Number(await q1(`select calorie_goal from public.profiles where user_id='${uid}'`)) === 3200);
  const mm = (await sql(`select meal_type, calories::float c, protein::float p, photo_path from public.meals where user_id='${uid}' and meal_type='almoco'`))[0];
  ok('T20 totais da refeição gravados e foto ligada à conta', mm && mm.c === 650 && mm.p === 52 && mm.photo_path && mm.photo_path.startsWith(uid + '/'), mm);
  const fl = await L.call('GET', '/__test/files');
  ok('T20 a foto foi para o Storage da conta (1 arquivo)', fl.length === 1, fl);
  ok('T20 a tela mostra os dados novos sem recarregar', await p.evaluate(() => DB.meals.length === 3 && DB.meals.some(m => m.mealType === 'almoco' && m.foods.length === 2)));
  ok('T20 aviso informa o que foi adicionado', /Adicionado:.*2 refeições/.test(await p.evaluate(() => document.querySelector('#toast') ? document.querySelector('#toast').textContent : '')), await p.evaluate(() => document.body.innerText.slice(-200)));

  // ---- repetir o mesmo arquivo não duplica e não deixa foto órfã
  await open_(null, JSON.stringify(day)); await click(p, 'impgo'); await idle();
  ok('T20 importar o mesmo arquivo de novo não duplica nada', await cnt('meals') === before.m + 2 && await cnt('meal_items') === 4 && await cnt('foods') === before.f + 1);
  ok('T20 …e a foto repetida não fica órfã no Storage', (await L.call('GET', '/__test/files')).length === 1, await L.call('GET', '/__test/files'));
  ok('T20 …e o aviso diz que não há nada novo', /Nada novo/.test(await p.evaluate(() => document.querySelector('#toast') ? document.querySelector('#toast').textContent : '')));

  // ---- dia seguinte: outro arquivo soma
  const d2 = { importMode: 'merge', meals: [{ id: 'm-dia-3', date: today(), mealType: 'jantar', calories: 500, protein: 40, foods: [{ id: 'i-dia-9', name: 'Sopa', quantity: '400 ml', calories: 500, protein: 40, carbs: 30, fat: 15 }] }] };
  await open_(null, JSON.stringify(d2)); await click(p, 'impgo'); await idle();
  ok('T20 outro dia soma sem mexer no resto', await cnt('meals') === before.m + 3 && await cnt('meal_items') === 5);

  // ---- validações do campo importMode
  await open_(null, JSON.stringify({ ...d2, importMode: 'replace' }));
  ok('T20 importMode diferente de "merge" é recusado e nada muda', /Importação falhou/.test(await txt(p, '#sheet')) && await cnt('meals') === before.m + 3);
  await click(p, 'close');
  await open_(null, JSON.stringify({ importMode: 'merge', meals: [{ id: 'x', date: 'ontem', mealType: 'almoco', calories: 1, protein: 1, foods: [] }] }));
  ok('T20 refeição com data inválida é recusada e nada muda', /Importação falhou/.test(await txt(p, '#sheet')) && await cnt('meals') === before.m + 3);
  await click(p, 'close');
  await open_(null, JSON.stringify({ importMode: 'merge', email: 'a@b.c', meals: [] }));
  ok('T20 arquivo parcial com e-mail/credencial continua recusado', /não é permitido/.test(await txt(p, '#sheet')));
  await click(p, 'close');

  // ---- o arquivo feito pelo script gerador (scripts/refeicoes-do-dia.py) é aceito pelo app
  const W = '/tmp/ft-gen'; L.fs.mkdirSync(W, { recursive: true });
  L.fs.writeFileSync(W + '/backup.json', JSON.stringify(base)); L.fs.writeFileSync(W + '/foto.jpg', Buffer.from(jpg.split(',')[1], 'base64'));
  L.fs.writeFileSync(W + '/entrada.json', JSON.stringify({ data: today(), refeicoes: [{ tipo: 'jantar', foto: W + '/foto.jpg', itens: [{ alimento: 'ovo', quantidade: 100 }, { nome: 'Salada', quantidade: 80, unidade: 'g', kcal: 15, prot: 1, carb: 3, gord: 0.2, salvar: true }] }] }));
  const out = require('child_process').execFileSync('python3', ['-I', L.path.join(__dirname, '../../scripts/refeicoes-do-dia.py'), W + '/entrada.json', '--backup', W + '/backup.json', '--saida', W], { encoding: 'utf8' });
  const gen = L.fs.readFileSync(`${W}/fittrack-refeicoes-${today()}.json`, 'utf8'), gj = JSON.parse(gen);
  ok('T20 script: calcula pela biblioteca (ovo 100 g = 144 kcal), marca estimado e soma a refeição', gj.importMode === 'merge' && gj.meals[0].calories === 159 && gj.meals[0].protein === 13.6 && /Salada.*ESTIMADO/.test(out) && /Ovo.*biblioteca/.test(out), out);
  ok('T20 script: o arquivo não leva perfil, e-mail nem credenciais', !/profile|email|token|user_id|password/i.test(gen));
  const mb = await cnt('meals'), ib = await cnt('meal_items'), fb = await cnt('foods');
  await open_(null, gen);
  ok('T20 script: o app aceita o arquivo gerado e pede para adicionar', /Adicionar à sua conta/.test(await txt(p, '#sheet')), await txt(p, '#sheet'));
  await click(p, 'impgo'); await idle();
  ok('T20 script: entrou 1 refeição com 2 itens, a Salada na biblioteca e a foto', await cnt('meals') === mb + 1 && await cnt('meal_items') === ib + 2 && await cnt('foods') === fb + 1 && (await L.call('GET', '/__test/files')).length === 2);
  ok('T20 script: totais gravados (159 kcal, 13,6 g de proteína)', (await sql(`select calories::float c, protein::float p from public.meals where user_id='${uid}' and meal_type='jantar' and calories=159`)).length === 1);

  // ---- substituir continua funcionando para backup completo
  await open_('replace', JSON.stringify(base));
  ok('T20 backup completo em "Substituir tudo" continua pedindo confirmação vermelha', /Substituir os dados da conta/.test(await txt(p, '#sheet')) && /Substituir dados/.test(await txt(p, '#sheet')));
  await click(p, 'impgo'); await idle();
  ok('T20 substituir apaga o resto e deixa só o conteúdo do arquivo', await cnt('meals') === 1 && await cnt('foods') === 1 && (await L.call('GET', '/__test/files')).length === 0);
  ok('Sem erros no console', p.errs.length === 0, p.errs);
  await b.close();
  process.exit(L.summary() ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
