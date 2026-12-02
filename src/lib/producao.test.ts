import { describe, expect, it } from 'vitest';
import { apontamentoDeTrecho, lerPrumadas, qtdPorPano } from './producao';
import { importarDiario } from './importar';
import { executadoItem } from './calc';
import type { Obra } from './types';

const obra = (): Obra => ({
  id: 'o', nome: 'T', cliente: '', endereco: '', numeroContrato: '', valorContrato: 0,
  dataInicio: '2026-01-01', dataFim: '2026-03-01', status: 'em_andamento', observacoes: '', criadoEm: '2026-01-01',
  medicoes: [], lancamentos: [],
  // 2 fachadas: frente 600 m² (10 pav × 6 prumadas = 60 panos de 10 m²) e fundos 400 m²
  locais: [
    { id: 'f', nome: 'Fachada frente', area: 600, pavimentos: 10, prumadas: 6 },
    { id: 'u', nome: 'Fachada fundos', area: 400, pavimentos: 10, prumadas: 4 },
  ],
  itens: [{ id: 'p', codigo: '4.2', descricao: 'Pintura', unidade: 'm²', quantidade: 1000, precoUnitario: 30, custoUnitario: 20,
    execucao: 'propria', responsavel: '', inicioPrevisto: '2026-01-01', fimPrevisto: '2026-02-28', locais: ['f', 'u'] }],
  apontamentos: [],
});

describe('produção pelo diário', () => {
  it('divide a quantidade da etapa por local e por pano', () => {
    const o = obra();
    expect(qtdPorPano(o, o.itens[0], o.locais![0])).toBeCloseTo(10);
    expect(qtdPorPano(o, o.itens[0], o.locais![1])).toBeCloseTo(10);
  });

  it('converte um trecho (prumada + pavimentos) em quantidade e percentual', () => {
    const o = obra();
    const r = apontamentoDeTrecho(o, o.itens[0], o.locais![0], '2026-01-10', [3], 12, 8);
    // pavimentos 8 a 10 existem (3 panos) → 30 m² = 3% da etapa
    expect(r.apontamento!.panos).toHaveLength(3);
    expect(r.apontamento!.quantidade).toBeCloseTo(30);
    const o2 = { ...o, apontamentos: [r.apontamento!] };
    expect(executadoItem(o2, 'p', '2026-01-10')).toBeCloseTo(3);
    // registrar o mesmo trecho de novo não conta em dobro
    expect(apontamentoDeTrecho(o2, o.itens[0], o.locais![0], '2026-01-11', [3], 10, 8).apontamento).toBeNull();
  });

  it('importa o diário por trecho e por quantidade', () => {
    const o = obra();
    const { registros, avisos } = importarDiario(o, [
      { Data: '05/01/2026', Etapa: '4.2', Local: 'fachada frente', Prumada: '1-2', 'Pavimento inicial': 10, 'Pavimento final': 6 },
      { Data: '05/01/2026', Etapa: '4.2', Local: 'Fachada frente', Prumada: '2', 'Pavimento inicial': 6, 'Pavimento final': 5 },
      { Data: '06/01/2026', Etapa: '4.2', Local: 'Fachada fundos', Quantidade: '45,5' },
    ]);
    expect(registros.map((r) => Math.round(r.quantidade * 100) / 100)).toEqual([100, 10, 45.5]);
    expect(avisos.some((a) => a.includes('já estavam registrados'))).toBe(true);
  });

  it('lê prumadas em vários formatos', () => {
    expect(lerPrumadas('1-3')).toEqual([1, 2, 3]);
    expect(lerPrumadas('2, 5')).toEqual([2, 5]);
    expect(lerPrumadas('P4')).toEqual([4]);
  });
});

describe('tamanho dos panos', () => {
  it('pano vale pela largura do balancim e altura do pavimento; registro antigo é recalculado', async () => {
    const { qtdPorPano, quantidadeDoApontamento, percentualPorDiario } = await import('./producao');
    const o = obra();
    // fachada frente: 2 prumadas (6 m e 2 m) x 2 pavimentos (térreo 4 m, 1º 2 m)
    o.locais![0] = { ...o.locais![0], prumadas: 2, pavimentos: 2, larguras: [6, 2], alturas: [4, 2] };
    const item = o.itens[0]; // 600 m² na frente
    expect(qtdPorPano(o, item, o.locais![0], 1, 1)).toBeCloseTo(600 * (6 / 8) * (4 / 6)); // 300
    expect(qtdPorPano(o, item, o.locais![0], 2, 2)).toBeCloseTo(600 * (2 / 8) * (2 / 6)); // 50
    const ap = { id: 'x', data: '2026-01-05', itemId: 'p', localId: 'f', quantidade: 999, panos: ['1-1'] };
    o.apontamentos = [ap];
    expect(quantidadeDoApontamento(o, ap)).toBeCloseTo(300);
    expect(percentualPorDiario(o, item, '2026-01-31')).toBeCloseTo(30); // 300 de 1000
    // corrigiu o balancim P1 para 4 m → o mesmo registro passa a valer menos
    o.locais![0] = { ...o.locais![0], larguras: [4, 2] };
    expect(quantidadeDoApontamento(o, ap)).toBeCloseTo(600 * (4 / 6) * (4 / 6));
  });
});

describe('platibanda', () => {
  it('entra como nível acima do último pavimento, na proporção da altura', async () => {
    const { fracaoPavimento, pavimentosDeCima, apontamentoDeTrecho, niveis } = await import('./producao');
    const o = obra();
    const f = { ...o.locais![0], pavimentos: 6, prumadas: 2, alturas: [3, 3, 3, 3, 3, 3], platibanda: 2 };
    o.locais![0] = f;
    expect(niveis(f)).toBe(7);
    expect(pavimentosDeCima(f)[0]).toBe(7);
    expect(fracaoPavimento(f, 7)).toBeCloseTo(2 / 20);
    expect(fracaoPavimento(f, 1)).toBeCloseTo(3 / 20);
    // trecho da platibanda ao 5º = níveis 7, 6, 5 numa prumada
    const r = apontamentoDeTrecho(o, o.itens[0], f, '2026-01-05', [1], 7, 5);
    expect(r.apontamento!.panos).toEqual(['1-5', '1-6', '1-7']);
    expect(r.apontamento!.quantidade).toBeCloseTo(600 * 0.5 * (8 / 20)); // metade da largura × (3+3+2)/20 da altura
  });

  it('o comentário do RDO entende "platibanda"', async () => {
    const { interpretarComentario } = await import('./maiscontrole');
    const o = obra();
    o.locais = [{ id: 'a', nome: 'Bloco A', tipo: 'fachada', area: 1000, pavimentos: 6, prumadas: 54, platibanda: 2 }];
    expect(interpretarComentario('Bloco A, P12, platibanda ao 4', o)).toMatchObject({ prumadas: [12], pavDe: 7, pavAte: 4 });
    expect(interpretarComentario('Bloco A P3 do 6 à platibanda', o)).toMatchObject({ prumadas: [3], pavDe: 6, pavAte: 7 });
    expect(interpretarComentario('Bloco A, P5, platibanda', o)).toMatchObject({ prumadas: [5], pavDe: 7, pavAte: 7 });
    expect(interpretarComentario('Bloco A, P5, pav 6 ao 3', o)).toMatchObject({ pavDe: 6, pavAte: 3 });
  });
});

describe('formato da fachada e panos em execução', () => {
  it('panos inexistentes saem da conta; em execução vale 50% e pronto substitui', async () => {
    const { qtdPorPano, apontamentoDeTrecho, percentualPorDiario, panosExistentes } = await import('./producao');
    const o = obra();
    // frente: 2 colunas iguais x 6 pavimentos + platibanda; a coluna 2 só tem 5 pavimentos e não tem platibanda
    o.locais![0] = { ...o.locais![0], prumadas: 2, pavimentos: 6, platibanda: 2, alturas: [3, 3, 3, 3, 3, 3], inexistentes: ['2-6', '2-7'] };
    const f = o.locais![0];
    expect(panosExistentes(f)).toBe(12);
    // área relativa: coluna 1 = 20 m de altura, coluna 2 = 15 m → total 35; pano 3 m de uma coluna = 3/35 da frente (600 m²)
    expect(qtdPorPano(o, o.itens[0], f, 1, 1)).toBeCloseTo((600 * 3) / 35);
    expect(qtdPorPano(o, o.itens[0], f, 2, 6)).toBe(0);
    // coluna 2 inteira em execução, depois o 1º pav pronto
    const r1 = apontamentoDeTrecho(o, o.itens[0], f, '2026-01-05', [2], 7, 1, { situacao: 'execucao' });
    expect(r1.apontamento!.panos).toHaveLength(5); // só os que existem
    o.apontamentos = [r1.apontamento!];
    const metade = (600 * 15) / 35 / 2; // 5 panos x 3 m = 15/35 da frente, a 50%
    expect(percentualPorDiario(o, o.itens[0], '2026-01-31')).toBeCloseTo((metade / 1000) * 100);
    const r2 = apontamentoDeTrecho(o, o.itens[0], f, '2026-01-06', [2], 1, 1);
    o.apontamentos.push(r2.apontamento!);
    const esperado = metade - (600 * 3) / 35 / 2 + (600 * 3) / 35; // 1º pav passa de 50% para 100%
    expect(percentualPorDiario(o, o.itens[0], '2026-01-31')).toBeCloseTo((esperado / 1000) * 100);
  });
});

it('comentário "em execução" marca o trecho como em execução', async () => {
  const { interpretarComentario } = await import('./maiscontrole');
  const o = obra();
  o.locais = [{ id: 'a', nome: 'Bloco A', tipo: 'fachada', area: 1000, pavimentos: 6, prumadas: 54 }];
  expect(interpretarComentario('Bloco A, P12, pav 6 ao 3, em execução', o)).toMatchObject({ prumadas: [12], pavDe: 6, pavAte: 3, situacao: 'execucao' });
  expect(interpretarComentario('Bloco A, P12, pav 6 ao 3', o).situacao).toBeUndefined();
});

it('separa administração de execução e avanço automático segue o cronograma', async () => {
  const { ehAdministracao, vaiNoMapa } = await import('./producao');
  const { executadoItem } = await import('./calc');
  const o = obra();
  const base = { ...o.itens[0], locais: undefined, fases: undefined };
  const adm = { ...base, id: 'a1', codigo: '1.4', descricao: 'Taxa de administração local', unidade: 'vb', quantidade: 1, inicioPrevisto: '2026-01-01', fimPrevisto: '2026-01-31', avancoAutomatico: true };
  const outro = { ...base, id: 'e1', codigo: '3.1', descricao: 'Impermeabilização da cobertura' };
  o.itens.push(adm, outro);
  expect(ehAdministracao(adm)).toBe(true);
  expect(ehAdministracao(outro)).toBe(false);
  expect(ehAdministracao({ ...outro, grupo: 'administracao' })).toBe(true);
  expect(vaiNoMapa(o, o.itens[0])).toBe(true); // pintura ligada às fachadas
  expect(vaiNoMapa(o, adm)).toBe(false);
  expect(executadoItem(o, 'a1', '2026-01-16')).toBeCloseTo((16 / 31) * 100);
});
