import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { aplicarRevisao, importarFinanceiro, importarFinanceiroIncremental, lerPlanilhaFinanceira } from './importar';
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

describe('planilha atualizada: importa só a partir do último lançamento computado', () => {
  const cab = ['Data', 'Descrição', 'Quantidade', 'Valor total'];
  const d1 = [cab, ['01/12/2026', 'Rejunte', 10, 45], ['02/12/2026', 'Silicone', 2, 50], ['02/12/2026', 'Silicone', 2, 50]];
  const r1 = [['Data', 'Descrição', 'Valor'], ['15/12/2026', 'Parcela 01', 23150]];
  const importar = async (o: Obra, abas: Record<string, unknown[][]>) => {
    const { linhas } = await lerPlanilhaFinanceira(arquivo(abas));
    const r = importarFinanceiroIncremental(o, linhas, '2026-12-20');
    return { r, obra: { ...o, lancamentos: [...o.lancamentos, ...r.novos], importacoesFinanceiras: r.marcas } as Obra };
  };

  it('1ª vez traz tudo (inclusive duas compras iguais); 2ª só as linhas novas', async () => {
    const a = await importar(obra, { Despesas: d1, Receitas: r1 });
    expect(a.r.novos.length).toBe(4);
    expect(a.obra.importacoesFinanceiras?.despesas.linha).toBe(4);
    const b = await importar(a.obra, { Despesas: [...d1, ['05/12/2026', 'Hidrofugante', 18, 900], ['05/12/2026', 'Silicone', 2, 50]], Receitas: [...r1, ['15/01/2027', 'Parcela 02', 23150]] });
    expect(b.r.novos.map((x) => [x.descricao, x.valor])).toEqual([['Hidrofugante', 900], ['Silicone', 50], ['Parcela 02', 23150]]);
    const c = await importar(b.obra, { Despesas: [...d1, ['05/12/2026', 'Hidrofugante', 18, 900], ['05/12/2026', 'Silicone', 2, 50]], Receitas: [...r1, ['15/01/2027', 'Parcela 02', 23150]] });
    expect(c.r.novos.length).toBe(0);
  });

  it('linha inserida acima e linha antiga corrigida: acha o marcador e manda a correção para revisão', async () => {
    const a = await importar(obra, { Despesas: d1 });
    const nova = [cab, ['01/12/2026', 'Rejunte', 10, 47], ['02/12/2026', 'Silicone', 2, 50], ['02/12/2026', 'Fita crepe', 1, 8], ['02/12/2026', 'Silicone', 2, 50], ['06/12/2026', 'Broxa', 3, 30]];
    const b = await importar(a.obra, { Despesas: nova });
    expect(b.r.novos.map((x) => x.descricao)).toEqual(['Broxa']);
    expect(b.r.avisos.join(' ')).toMatch(/mudou de linha \(4 → 5\)/);
    // a linha 2 (Rejunte 45 → 47) e a Fita crepe incluída no meio vão para a revisão; nada muda sem aprovação
    const rv = b.r.revisao[0];
    expect(rv.alterados.map((x) => [x.atual.valor, x.novo.valor, x.campos])).toEqual([[45, 47, ['valor']]]);
    expect(rv.incluidos.map((x) => x.descricao)).toEqual(['Fita crepe']);
    expect(rv.removidos).toEqual([]);
    const ap = aplicarRevisao(b.obra.lancamentos, rv.alterados, rv.incluidos, []);
    expect(ap.filter((x) => x.descricao === 'Rejunte').map((x) => x.valor)).toEqual([47]);
    expect(ap.length).toBe(5);
  });

  it('última linha computada apagada: confere um a um sem duplicar', async () => {
    const a = await importar(obra, { Despesas: [...d1, ['03/12/2026', 'Broxa', 3, 30]] });
    const b = await importar(a.obra, { Despesas: [...d1, ['07/12/2026', 'Remox', 5, 200]] });
    expect(b.r.novos.map((x) => x.descricao)).toEqual(['Remox']);
    expect(b.r.avisos.join(' ')).toMatch(/linha 5 do último lançamento computado .* foi alterada ou apagada/);
    expect(b.r.revisao[0].removidos.map((x) => x.descricao)).toEqual(['Broxa']);
  });

  it('sem os lançamentos daquela aba no app (apagados), o marcador é ignorado', async () => {
    const a = await importar(obra, { Despesas: d1 });
    const b = await importar({ ...a.obra, lancamentos: [] } as Obra, { Despesas: d1 });
    expect(b.r.novos.length).toBe(3);
  });

  it('a última linha computada foi corrigida: vai para revisão, sem duplicar', async () => {
    const a = await importar(obra, { Despesas: [...d1, ['03/12/2026', 'Broxa', 3, 30]] });
    const b = await importar(a.obra, { Despesas: [...d1, ['03/12/2026', 'Broxa', 3, 36], ['08/12/2026', 'Remox', 5, 200]] });
    expect(b.r.novos.map((x) => x.descricao)).toEqual(['Remox']);
    const rv = b.r.revisao[0];
    expect(rv.alterados.map((x) => [x.atual.valor, x.novo.valor])).toEqual([[30, 36]]);
    expect(rv.removidos).toEqual([]);
  });

  it('data e descrição corrigidas em linha antiga', async () => {
    const a = await importar(obra, { Despesas: [...d1, ['03/12/2026', 'Broxa', 3, 30]] });
    const nova = [cab, ['01/12/2026', 'Rejunte cinza', 10, 45], ['03/12/2026', 'Silicone', 2, 50], d1[3], ['03/12/2026', 'Broxa', 3, 30]];
    const b = await importar(a.obra, { Despesas: nova });
    expect(b.r.novos).toEqual([]);
    expect(b.r.revisao[0].alterados.map((x) => x.campos)).toEqual([['descrição'], ['data']]);
  });
});

