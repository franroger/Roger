import { describe, expect, it } from 'vitest';
import { apropriarDespesas, custoPorEtapa } from './apropriacao';
import { analisarObra } from './calc';
import type { ItemOrcamento, Lancamento, Obra } from './types';

const item = (id: string, codigo: string, valor: number, extra: Partial<ItemOrcamento> = {}): ItemOrcamento => ({
  id, codigo, descricao: `Serviço ${codigo}`, unidade: 'm²', quantidade: 1, precoUnitario: valor, custoUnitario: valor * 0.7,
  execucao: 'propria', responsavel: '', inicioPrevisto: '2026-01-01', fimPrevisto: '2026-12-31', ...extra,
});
const desp = (id: string, data: string, valor: number, categoria: Lancamento['categoria'], itemId?: string): Lancamento => ({
  id, data, tipo: 'despesa', categoria, descricao: id, valor, itemId,
});
const base = (): Obra => ({
  id: 'o', nome: 'Teste', cliente: '', endereco: '', numeroContrato: '', valorContrato: 0, dataInicio: '2026-01-01', dataFim: '2026-12-31',
  status: 'em_andamento', observacoes: '', criadoEm: '2026-01-01',
  itens: [item('adm', '1.1', 10000, { descricao: 'Taxa de administração local' }), item('a', '2.1', 30000), item('b', '2.2', 10000)],
  medicoes: [
    { id: 'm1', data: '2026-03-20', itemId: 'a', percentual: 10 }, // R$ 3.000 medidos em março
    { id: 'm2', data: '2026-03-25', itemId: 'b', percentual: 10 }, // R$ 1.000 medidos em março
  ],
  lancamentos: [],
});

describe('apropriação automática de despesas', () => {
  it('rateia material do mês pelo valor medido de cada etapa de execução', () => {
    const o = { ...base(), lancamentos: [desp('mat', '2026-03-10', 800, 'material')] };
    const { rateado, pendente } = custoPorEtapa(o, '2026-03-31');
    expect(rateado.get('a')).toBeCloseTo(600); // 3.000 / 4.000
    expect(rateado.get('b')).toBeCloseTo(200);
    expect(rateado.get('adm')).toBeUndefined(); // material não vai para administração
    expect(pendente).toBe(0);
  });

  it('despesa lançada direto na etapa não é rateada', () => {
    const o = { ...base(), lancamentos: [desp('d', '2026-03-10', 500, 'material', 'b')] };
    const ap = apropriarDespesas(o, '2026-03-31');
    expect(ap[0].criterio).toBe('direta');
    expect(custoPorEtapa(o, '2026-03-31').direto.get('b')).toBe(500);
  });

  it('aluguel/equipamento vai para administração; sem medição no mês usa o cronograma', () => {
    const o = { ...base(), lancamentos: [desp('and', '2026-03-05', 1000, 'equipamento')] };
    const ap = apropriarDespesas(o, '2026-03-31')[0];
    expect(ap.criterio).toBe('cronograma');
    expect(ap.partes.get('adm')).toBeCloseTo(1000);
  });

  it('mês sem produção usa o acumulado medido até o mês', () => {
    const o = { ...base(), lancamentos: [desp('mo', '2026-04-15', 400, 'mao_obra_propria')] };
    const ap = apropriarDespesas(o, '2026-04-30')[0];
    expect(ap.criterio).toBe('acumulado');
    expect(ap.partes.get('a')).toBeCloseTo(300);
  });

  it('entra no gasto por etapa da análise; modo manual deixa sem etapa', () => {
    const o = { ...base(), lancamentos: [desp('mat', '2026-03-10', 800, 'material')] };
    const a = analisarObra(o, '2026-03-31');
    expect(a.itens.find((x) => x.item.id === 'a')!.gasto).toBeCloseTo(600);
    expect(a.despesasRateadas).toBeCloseTo(800);
    expect(a.despesasSemEtapa).toBe(0);
    const m = analisarObra({ ...o, apropriacao: 'manual' }, '2026-03-31');
    expect(m.despesasSemEtapa).toBe(800);
    expect(m.despesasRateadas).toBe(0);
  });
});
