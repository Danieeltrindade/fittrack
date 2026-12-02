#!/usr/bin/env python3
"""Monta o arquivo .json das refeições de um dia, para importar no FitTrack em modo "Adicionar".

Uso:
  python3 scripts/refeicoes-do-dia.py entrada.json --backup fittrack-backup.json [--saida pasta]

entrada.json (exemplo):
{
  "data": "2026-12-01",
  "refeicoes": [
    { "tipo": "almoco",                       // cafe | almoco | lanche | jantar | outras
      "foto": "prato.jpg",                     // opcional: vira miniatura JPEG da refeição
      "itens": [
        { "alimento": "Arroz Cozido", "quantidade": 180 },       // da biblioteca (usa os valores cadastrados)
        { "nome": "Frango grelhado", "quantidade": 150, "unidade": "g",
          "kcal": 247, "prot": 46.5, "carb": 0, "gord": 5.4,      // estimado (marcado no resumo)
          "salvar": true }                                        // opcional: também cadastra na biblioteca
      ] } ] }

O arquivo gerado traz "importMode": "merge": o app só adiciona e nunca substitui a conta. Não leva perfil, e-mail nem
credenciais. Os valores de itens fora da biblioteca são estimativas e aparecem marcados no resumo impresso.
"""
import argparse, base64, io, json, os, sys, unicodedata, uuid

TIPOS = {'cafe', 'almoco', 'lanche', 'jantar', 'outras'}
MAX_URL = 380 * 1024   # o app aceita até 400 KB por foto (data URL)


def norm(s):
    s = unicodedata.normalize('NFD', str(s).lower())
    return ''.join(c for c in s if unicodedata.category(c) != 'Mn').strip()


def num(x, nome):
    if isinstance(x, bool) or not isinstance(x, (int, float)) or x < 0:
        sys.exit(f'valor inválido em {nome}: {x!r}')
    return float(x)


def r1(x):
    return round(x + 1e-9, 1)


def achar(lib, nome):
    n = norm(nome)
    exato = [f for f in lib if norm(f['name']) == n]
    if len(exato) == 1:
        return exato[0]
    parcial = [f for f in lib if n in norm(f['name']) or norm(f['name']) in n]
    if len(parcial) == 1:
        return parcial[0]
    if len(parcial) > 1:
        sys.exit(f'"{nome}" combina com mais de um alimento da biblioteca: ' + ', '.join(f['name'] for f in parcial) + '. Use o nome completo.')
    return None


def miniatura(caminho):
    from PIL import Image, ImageOps
    im = ImageOps.exif_transpose(Image.open(caminho)).convert('RGB')
    for lado, q in ((1000, 72), (900, 68), (800, 62), (700, 58), (600, 52), (480, 48)):
        c = im.copy(); c.thumbnail((lado, lado))
        buf = io.BytesIO(); c.save(buf, 'JPEG', quality=q, optimize=True)
        url = 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()
        if len(url) <= MAX_URL:
            return url
    sys.exit(f'não consegui reduzir a foto {caminho} para menos de 400 KB')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('entrada'); ap.add_argument('--backup', required=True, help='backup .json do FitTrack (para ler a biblioteca de alimentos)')
    ap.add_argument('--saida', default='.', help='pasta onde gravar o arquivo')
    a = ap.parse_args()

    try:
        ent = json.load(open(a.entrada, encoding='utf-8'))
        lib = json.load(open(a.backup, encoding='utf-8')).get('foods', [])
    except (OSError, ValueError) as e:
        sys.exit(f'não consegui ler os arquivos: {e}')
    data = ent.get('data', '')
    if not (isinstance(data, str) and len(data) == 10 and data[4] == '-' and data[7] == '-'):
        sys.exit('"data" deve ser AAAA-MM-DD')

    refeicoes, novos, fotos, linhas = [], [], {}, []
    for i, rf in enumerate(ent.get('refeicoes', [])):
        tipo = rf.get('tipo')
        if tipo not in TIPOS:
            sys.exit(f'refeição {i + 1}: "tipo" deve ser um de {sorted(TIPOS)}')
        itens, kcal, prot = [], 0.0, 0.0
        for it in rf.get('itens', []):
            q = num(it.get('quantidade'), 'quantidade')
            if 'alimento' in it:
                f = achar(lib, it['alimento'])
                if not f:
                    sys.exit(f'"{it["alimento"]}" não está na biblioteca. Informe nome, kcal, prot, carb e gord (estimados).')
                k = q / f['portion']
                nome, un, origem = f['name'], f['unit'], 'biblioteca'
                v = {m: f.get(m, 0) * k for m in ('calories', 'protein', 'carbs', 'fat')}
            else:
                nome, un, origem = it['nome'], it.get('unidade', 'g'), 'ESTIMADO'
                v = {'calories': num(it['kcal'], 'kcal'), 'protein': num(it['prot'], 'prot'), 'carbs': num(it.get('carb', 0), 'carb'), 'fat': num(it.get('gord', 0), 'gord')}
                if it.get('salvar') and not achar(lib, nome) and not any(norm(n['name']) == norm(nome) for n in novos):
                    novos.append({'id': str(uuid.uuid4()), 'name': nome, 'portion': q, 'unit': un, 'calories': r1(v['calories']), 'protein': r1(v['protein']), 'carbs': r1(v['carbs']), 'fat': r1(v['fat'])})
            qtxt = (str(int(q)) if q == int(q) else str(q)) + ' ' + un
            itens.append({'id': str(uuid.uuid4()), 'name': nome, 'quantity': qtxt, 'calories': r1(v['calories']), 'protein': r1(v['protein']), 'carbs': r1(v['carbs']), 'fat': r1(v['fat'])})
            kcal += v['calories']; prot += v['protein']
            linhas.append((tipo, nome, qtxt, v['calories'], v['protein'], v['carbs'], v['fat'], origem))
        if not itens:
            sys.exit(f'refeição {i + 1} sem itens')
        m = {'id': str(uuid.uuid4()), 'date': data, 'mealType': tipo, 'calories': r1(kcal), 'protein': r1(prot), 'foods': itens}
        if rf.get('foto'):
            chave = f'p{len(fotos) + 1}'; fotos[chave] = miniatura(rf['foto']); m['photo'] = chave
        refeicoes.append(m)

    doc = {'app': 'FitTrack', 'importMode': 'merge', 'schemaVersion': 3, 'meals': refeicoes}
    if novos: doc['foods'] = novos
    if fotos: doc['photos'] = fotos
    os.makedirs(a.saida, exist_ok=True)
    caminho = os.path.join(a.saida, f'fittrack-refeicoes-{data}.json')
    json.dump(doc, open(caminho, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    print(f'{"refeição":9} {"item":34} {"qtd":9} {"kcal":>6} {"prot":>6} {"carb":>6} {"gord":>6}  origem')
    for t, n, q, k, p, c, g, o in linhas:
        print(f'{t:9} {n[:34]:34} {q:9} {k:6.0f} {p:6.1f} {c:6.1f} {g:6.1f}  {o}')
    tk = sum(l[3] for l in linhas); tp = sum(l[4] for l in linhas); tc = sum(l[5] for l in linhas); tg = sum(l[6] for l in linhas)
    print(f'{"TOTAL":9} {"":34} {"":9} {tk:6.0f} {tp:6.1f} {tc:6.1f} {tg:6.1f}')
    if novos: print('Novos na biblioteca:', ', '.join(n['name'] for n in novos))
    print('Arquivo:', caminho)


if __name__ == '__main__':
    main()
