import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { importarFinanceiro, lerPlanilhaFinanceira } from './importar';
import type { Obra } from './types';

const obra = { itens: [], lancamentos: [], medicoes: [] } as unknown as Obra;
const arquivo = (abas: Record<string, unknown[][]>) => {
  const wb = XLSX.utils.book_new();
  for (const [n, aoa] of Object.entries(abas)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), n);
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new File([buf], 'custos.xlsx');
};

describe('planilha financeira com aba de receitas', () => {
  it('lê despesas e receitas pelo nome da aba', async () => {
    const f = arquivo({
      Despesas: [['Data', 'Categoria', 'Descrição', 'Valor'], ['05/12/2026', 'Material', 'Rejunte', 450], ['08/12/2026', 'Equipamento', 'Balancim', 5000]],
      Receitas: [['Data', 'Descrição', 'Valor recebido'], ['15/04/2026', 'Sinal', 70000], ['15/12/2026', 'Parcela 01/20', 23150]],
      Resumo: [['Mês', 'Total', 'Saldo'], ['dez', 1, 2]],
    });
    const { linhas, abas } = await lerPlanilhaFinanceira(f);
    expect(abas).toEqual(['Despesas', 'Receitas']);
    const { registros } = importarFinanceiro(obra, linhas);
    const rec = registros.filter((r) => r.tipo === 'receita');
    expect(registros.filter((r) => r.tipo === 'despesa').map((r) => r.valor)).toEqual([450, 5000]);
    expect(rec.map((r) => [r.valor, r.categoria])).toEqual([[70000, 'adiantamento'], [23150, 'medicao']]);
  });

  it('primeira aba sem nome reconhecível + aba Recebimentos', async () => {
    const f = arquivo({
      Plan1: [['Data', 'Descrição', 'Valor', 'Obs'], ['05/12/2026', 'Cimento', 40, '']],
      Recebimentos: [['Data', 'Descrição', 'Valor', 'Obs'], ['15/12/2026', 'Parcela 01', 23150, '']],
      'Entrada de materiais': [['Data', 'Material', 'Qtd', 'Valor'], ['01/12/2026', 'Areia', 2, 300]],
    });
    const { linhas } = await lerPlanilhaFinanceira(f);
    const { registros } = importarFinanceiro(obra, linhas);
    expect(registros.map((r) => [r.tipo, r.valor])).toEqual([['despesa', 40], ['despesa', 300], ['receita', 23150]]);
  });

  it('quantidade comprada, valor unitário e valor total', async () => {
    const f = arquivo({
      Despesas: [
        ['Data', 'Descrição', 'Quantidade', 'Unidade', 'Valor unitário', 'Valor total'],
        ['05/12/2026', 'Rejunte', 20, 'kg', 4.5, 90],
        ['06/12/2026', 'Silicone', 3, 'un', 25, ''],
      ],
    });
    const { linhas } = await lerPlanilhaFinanceira(f);
    const { registros } = importarFinanceiro(obra, linhas);
    expect(registros.map((r) => [r.valor, r.quantidade, r.unidade])).toEqual([[90, 20, 'kg'], [75, 3, 'un']]);
  });
});
