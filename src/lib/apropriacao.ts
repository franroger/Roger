/**
 * Apropriação automática de despesas às etapas da planilha.
 *
 * Despesas lançadas sem etapa (material, mão de obra, aluguel...) são rateadas entre as etapas
 * pelo valor que cada uma produziu — o que pode entrar na medição — no mês da despesa:
 *   parte da etapa = despesa × (valor medido da etapa no mês ÷ valor medido do grupo no mês)
 * Valor medido = avanço físico do mês (%) × valor de venda da etapa.
 *
 * Grupos: material, mão de obra e terceirizados vão para os serviços de execução;
 * equipamento/andaime, administrativo e impostos vão para administração local.
 * Sem produção no mês, usa o acumulado medido até o fim do mês; sem nada medido, o cronograma.
 */
import { executadoItem, planejadoItem, valorVenda, custoPrevisto } from './calc';
import { ehAdministracao } from './producao';
import type { ItemOrcamento, Lancamento, Obra } from './types';

export type GrupoRateio = 'execucao' | 'administracao';
export type Criterio = 'direta' | 'mes' | 'acumulado' | 'cronograma' | 'pendente';

export const GRUPO_DA_CATEGORIA: Record<string, GrupoRateio> = {
  material: 'execucao',
  mao_obra_propria: 'execucao',
  terceirizado: 'execucao',
  outros: 'execucao',
  equipamento: 'administracao',
  administrativo: 'administracao',
  impostos: 'administracao',
};

export const ROTULO_CRITERIO: Record<Criterio, string> = {
  direta: 'Lançada direto na etapa',
  mes: 'Produção medida no mês',
  acumulado: 'Medido acumulado até o mês',
  cronograma: 'Previsto no cronograma do mês',
  pendente: 'Sem base para ratear',
};

export interface Apropriacao {
  lancamento: Lancamento;
  grupo?: GrupoRateio;
  criterio: Criterio;
  /** Parte de cada etapa (itemId → R$). */
  partes: Map<string, number>;
}

export const apropriacaoAtiva = (obra: Obra) => obra.apropriacao !== 'manual';

const fimDoMes = (mes: string) => {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(a, m, 0));
  return d.toISOString().slice(0, 10);
};
const fimMesAnterior = (mes: string) => {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, 0)).toISOString().slice(0, 10);
};
/** Peso em R$ da etapa: preço de venda; sem preço, o custo orçado. */
const valorBase = (i: ItemOrcamento) => valorVenda(i) || custoPrevisto(i);

export interface BaseMes {
  mes: string;
  grupo: GrupoRateio;
  criterio: Criterio;
  pesos: Map<string, number>; // itemId → R$ que serve de base
}

/** Base de rateio de um grupo num mês, com as quedas para acumulado e cronograma. */
export function baseDoMes(obra: Obra, mes: string, grupo: GrupoRateio): BaseMes {
  const todos = obra.itens.filter((i) => valorBase(i) > 0);
  const doGrupo = todos.filter((i) => (grupo === 'administracao') === ehAdministracao(i));
  const ate = fimDoMes(mes);
  const antes = fimMesAnterior(mes);
  const tentar = (itens: ItemOrcamento[]): BaseMes | null => {
    const calc = (f: (i: ItemOrcamento) => number, criterio: Criterio) => {
      const pesos = new Map<string, number>();
      for (const i of itens) {
        const v = f(i);
        if (v > 0.005) pesos.set(i.id, v);
      }
      return pesos.size ? { mes, grupo, criterio, pesos } : null;
    };
    return (
      calc((i) => ((executadoItem(obra, i.id, ate) - executadoItem(obra, i.id, antes)) / 100) * valorBase(i), 'mes') ??
      calc((i) => (executadoItem(obra, i.id, ate) / 100) * valorBase(i), 'acumulado') ??
      calc((i) => ((planejadoItem(i, ate) - planejadoItem(i, antes)) / 100) * valorBase(i), 'cronograma')
    );
  };
  return tentar(doGrupo) ?? tentar(todos) ?? { mes, grupo, criterio: 'pendente', pesos: new Map() };
}

const cache = new WeakMap<Obra, Map<string, Apropriacao[]>>();

/** Apropriação de todas as despesas até a data (diretas + rateadas). */
export function apropriarDespesas(obra: Obra, data: string): Apropriacao[] {
  let porData = cache.get(obra);
  if (!porData) cache.set(obra, (porData = new Map()));
  const salvo = porData.get(data);
  if (salvo) return salvo;

  const ids = new Set(obra.itens.map((i) => i.id));
  const bases = new Map<string, BaseMes>();
  const out: Apropriacao[] = [];
  for (const l of obra.lancamentos) {
    if (l.tipo !== 'despesa' || l.data > data) continue;
    if (l.itemId && ids.has(l.itemId)) {
      out.push({ lancamento: l, criterio: 'direta', partes: new Map([[l.itemId, l.valor]]) });
      continue;
    }
    if (!apropriacaoAtiva(obra)) {
      out.push({ lancamento: l, criterio: 'pendente', partes: new Map() });
      continue;
    }
    const grupo = GRUPO_DA_CATEGORIA[l.categoria] ?? 'execucao';
    // a base do mês corrente só vai até a data da análise
    const mes = l.data.slice(0, 7);
    const chave = `${mes}|${grupo}`;
    let b = bases.get(chave);
    if (!b) bases.set(chave, (b = baseDoMes(obra, mes, grupo)));
    const total = [...b.pesos.values()].reduce((s, v) => s + v, 0);
    const partes = new Map<string, number>();
    if (total > 0) for (const [id, v] of b.pesos) partes.set(id, (l.valor * v) / total);
    out.push({ lancamento: l, grupo, criterio: total > 0 ? b.criterio : 'pendente', partes });
  }
  porData.set(data, out);
  return out;
}

/** Totais por etapa: custo lançado direto e custo rateado. */
export function custoPorEtapa(obra: Obra, data: string) {
  const direto = new Map<string, number>();
  const rateado = new Map<string, number>();
  let pendente = 0;
  for (const a of apropriarDespesas(obra, data)) {
    if (a.criterio === 'pendente') pendente += a.lancamento.valor;
    const alvo = a.criterio === 'direta' ? direto : rateado;
    for (const [id, v] of a.partes) alvo.set(id, (alvo.get(id) ?? 0) + v);
  }
  return { direto, rateado, pendente };
}

/** Resumo mensal do rateio, para conferência. */
export function resumoMensal(obra: Obra, data: string) {
  const meses = new Map<string, { mes: string; grupo: GrupoRateio; criterio: Criterio; valor: number; qtd: number }>();
  for (const a of apropriarDespesas(obra, data)) {
    if (a.criterio === 'direta' || !a.grupo) continue;
    const k = `${a.lancamento.data.slice(0, 7)}|${a.grupo}`;
    const m = meses.get(k) ?? { mes: a.lancamento.data.slice(0, 7), grupo: a.grupo, criterio: a.criterio, valor: 0, qtd: 0 };
    m.valor += a.lancamento.valor;
    m.qtd++;
    meses.set(k, m);
  }
  return [...meses.values()].sort((x, y) => (x.mes < y.mes ? 1 : x.mes > y.mes ? -1 : x.grupo < y.grupo ? -1 : 1));
}
