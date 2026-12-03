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
 *
 * Regras de insumo: quando a descrição da despesa casa com uma regra (ex.: "cimento" → alvenaria,
 * chapisco, emboço), o rateio é feito só entre as etapas da regra — nunca vai para quem não consome —
 * pelo consumo acumulado até a data: quantidade executada de cada etapa × consumo por unidade.
 * A cada novo lançamento ou nova produção a divisão é refeita (o índice vai se atualizando).
 * Sem consumo definido, a base é a quantidade executada (mesma unidade) — o índice real sai de
 * quantidade comprada ÷ quantidade executada (ver indicesInsumo).
 */
import { executadoItem, planejadoItem, valorVenda, custoPrevisto } from './calc';
import { uid } from './format';
import { ehAdministracao } from './producao';
import type { ItemOrcamento, Lancamento, Obra, RegraInsumo } from './types';

export type GrupoRateio = 'execucao' | 'administracao';
export type Criterio = 'direta' | 'regra' | 'consumo' | 'orcado' | 'mes' | 'acumulado' | 'cronograma' | 'pendente';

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
  regra: 'Insumo de uma etapa só',
  consumo: 'Consumo das etapas executadas até a data',
  orcado: 'Consumo orçado (etapas ainda não executadas)',
  mes: 'Produção medida no mês',
  acumulado: 'Medido acumulado até o mês',
  cronograma: 'Previsto no cronograma do mês',
  pendente: 'Sem base para ratear',
};

export interface Apropriacao {
  lancamento: Lancamento;
  grupo?: GrupoRateio;
  regra?: RegraInsumo;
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

export interface BaseMes {
  mes: string;
  grupo: GrupoRateio | 'regra';
  criterio: Criterio;
  pesos: Map<string, number>; // itemId → R$ que serve de base
}

/**
 * Base de rateio num mês, com as quedas para acumulado e cronograma.
 * Com `etapas` (regra de insumo), só essas etapas entram e não há queda para as demais.
 */
export function baseDoMes(obra: Obra, mes: string, grupo: GrupoRateio | 'regra', etapas?: string[], coeficientes?: Record<string, number>): BaseMes {
  // com coeficientes (composição), o peso é o consumo: quantidade × coeficiente; senão, o valor produzido
  const temCoef = !!coeficientes && Object.values(coeficientes).some((c) => c > 0);
  const valorBase = (i: ItemOrcamento) => (temCoef ? i.quantidade * (coeficientes![i.id] ?? 0) : valorVenda(i) || custoPrevisto(i));
  const todos = obra.itens.filter((i) => valorBase(i) > 0);
  const doGrupo = etapas ? todos.filter((i) => etapas.includes(i.id)) : todos.filter((i) => (grupo === 'administracao') === ehAdministracao(i));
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
  return tentar(doGrupo) ?? (etapas ? null : tentar(todos)) ?? { mes, grupo, criterio: 'pendente', pesos: new Map() };
}

/**
 * Base de uma regra de insumo: consumo acumulado até a data nas etapas da regra.
 * Uma etapa só: vai inteiro para ela. Sem execução ainda: consumo orçado (quantidade da planilha × consumo).
 */
export function baseDaRegra(obra: Obra, regra: RegraInsumo, data: string): { criterio: Criterio; pesos: Map<string, number> } {
  const itens = obra.itens.filter((i) => regra.etapas.includes(i.id) && (i.quantidade > 0 || ehAdministracao(i)));
  if (itens.length === 1) return { criterio: 'regra', pesos: new Map([[itens[0].id, 1]]) };
  const coef = regra.coeficientes ?? {};
  const temCoef = itens.some((i) => (coef[i.id] ?? 0) > 0);
  const mesmaUnidade = new Set(itens.map((i) => unidadeNorm(i.unidade))).size === 1;
  // fator por unidade da etapa: consumo definido; sem consumo, a própria quantidade (mesma unidade) ou o preço
  const fator = (i: ItemOrcamento) => (temCoef ? (coef[i.id] ?? 0) : mesmaUnidade ? 1 : i.precoUnitario || i.custoUnitario);
  const calc = (f: (i: ItemOrcamento) => number) => {
    const m = new Map<string, number>();
    for (const i of itens) {
      const v = f(i) * fator(i);
      if (v > 1e-9) m.set(i.id, v);
    }
    return m;
  };
  const exec = calc((i) => (executadoItem(obra, i.id, data) / 100) * i.quantidade);
  if (exec.size) return { criterio: 'consumo', pesos: exec };
  const orc = calc((i) => i.quantidade);
  return orc.size ? { criterio: 'orcado', pesos: orc } : { criterio: 'pendente', pesos: new Map() };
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
    const regra = regraDoLancamento(obra, l);
    const mes = l.data.slice(0, 7);
    const chave = regra ? `r:${regra.id}` : `${mes}|${grupo}`;
    let b = bases.get(chave);
    if (!b) bases.set(chave, (b = regra ? { mes, grupo: 'regra', ...baseDaRegra(obra, regra, data) } : baseDoMes(obra, mes, grupo)));
    const total = [...b.pesos.values()].reduce((s, v) => s + v, 0);
    const partes = new Map<string, number>();
    if (total > 0) for (const [id, v] of b.pesos) partes.set(id, (l.valor * v) / total);
    out.push({ lancamento: l, grupo, regra, criterio: total > 0 ? b.criterio : 'pendente', partes });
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
  const meses = new Map<string, { mes: string; grupo: GrupoRateio; regra?: RegraInsumo; criterio: Criterio; valor: number; qtd: number }>();
  for (const a of apropriarDespesas(obra, data)) {
    if (a.criterio === 'direta' || !a.grupo) continue;
    const k = `${a.lancamento.data.slice(0, 7)}|${a.regra ? `r:${a.regra.id}` : a.grupo}|${a.criterio}`;
    const m = meses.get(k) ?? { mes: a.lancamento.data.slice(0, 7), grupo: a.grupo, regra: a.regra, criterio: a.criterio, valor: 0, qtd: 0 };
    m.valor += a.lancamento.valor;
    m.qtd++;
    meses.set(k, m);
  }
  return [...meses.values()].sort((x, y) => (x.mes < y.mes ? 1 : x.mes > y.mes ? -1 : x.grupo < y.grupo ? -1 : 1));
}

/* ------------------------------------------------------------------ */
/* Regras de insumo                                                      */
/* ------------------------------------------------------------------ */

export const normTxt = (s: string) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Palavras da regra: inteiras (aceitando plural); com * no fim, vale o começo da palavra. */
export function palavrasDaRegra(insumo: string): string[] {
  return insumo
    .split(/[,;\n]+/)
    .map((x) => normTxt(x).trim())
    .filter(Boolean);
}

export function casaPalavra(texto: string, palavra: string): boolean {
  const t = ` ${normTxt(texto).replace(/[^a-z0-9*]+/g, ' ')} `;
  const prefixo = palavra.endsWith('*');
  const p = escapar(palavra.replace(/\*+$/, '').replace(/[^a-z0-9]+/g, ' ').trim());
  if (!p) return false;
  return new RegExp(prefixo ? ` ${p}` : ` ${p}(?:s|es)? `).test(t);
}

/** Primeira regra cuja palavra aparece na descrição da despesa. */
export function regraDoLancamento(obra: Obra, l: Lancamento): RegraInsumo | undefined {
  const regras = obra.regrasInsumo ?? [];
  if (!regras.length || !l.descricao) return undefined;
  return regras.find((r) => r.etapas.length && palavrasDaRegra(r.insumo).some((p) => casaPalavra(l.descricao, p)));
}

/* ------------------------------------------------------------------ */
/* Composições de referência (consumo médio por unidade de serviço)     */
/* ------------------------------------------------------------------ */

/** Insumos: palavras que identificam a despesa e unidade de consumo. */
export const INSUMOS: Record<string, { nome: string; palavras: string; unidade: string }> = {
  cimento: { nome: 'Cimento', palavras: 'cimento', unidade: 'kg' },
  areia: { nome: 'Areia', palavras: 'areia', unidade: 'm³' },
  cal: { nome: 'Cal hidratada', palavras: 'cal, cal hidratada', unidade: 'kg' },
  brita: { nome: 'Brita', palavras: 'brita, pedra britada', unidade: 'm³' },
  colante: { nome: 'Argamassa colante / industrializada', palavras: 'argamassa colante, colante, ac iii, aciii, ac ii, acii, ac i, aci, argamassa industrializada', unidade: 'kg' },
  rejunte: { nome: 'Rejunte', palavras: 'rejunte', unidade: 'kg' },
  ceramica: { nome: 'Cerâmica / pastilha', palavras: 'ceramica, pastilha, porcelanato, azulejo, revestimento ceramico', unidade: 'm²' },
  bloco: { nome: 'Bloco / tijolo', palavras: 'bloco, tijolo', unidade: 'un' },
  tinta: { nome: 'Tinta', palavras: 'tinta', unidade: 'L' },
  selador: { nome: 'Selador / fundo', palavras: 'selador, fundo preparador', unidade: 'L' },
  massa: { nome: 'Massa corrida / acrílica', palavras: 'massa corrida, massa acrilica', unidade: 'kg' },
  textura: { nome: 'Textura', palavras: 'textura', unidade: 'kg' },
  hidrofugante: { nome: 'Hidrofugante', palavras: 'hidrofugante, silano, siloxano', unidade: 'L' },
  mastique: { nome: 'Mastique / selante PU', palavras: 'mastique, selante pu, poliuretano, pu, sikaflex, pu 40', unidade: 'L' },
  delimitador: { nome: 'Delimitador (tarucel)', palavras: 'tarucel, cordao de polietileno, delimitador', unidade: 'm' },
  silicone: { nome: 'Silicone', palavras: 'silicone', unidade: 'L' },
  epoxi: { nome: 'Resina epóxi', palavras: 'epoxi, sikadur, resina epoxi', unidade: 'kg' },
  manta: { nome: 'Manta asfáltica', palavras: 'manta', unidade: 'm²' },
  primer: { nome: 'Primer asfáltico', palavras: 'primer, emulsao asfaltica', unidade: 'L' },
  aco: { nome: 'Aço', palavras: 'aco, vergalh*, ferro', unidade: 'kg' },
  arame: { nome: 'Arame recozido', palavras: 'arame', unidade: 'kg' },
  concreto: { nome: 'Concreto usinado', palavras: 'concreto usinado', unidade: 'm³' },
  limpador: { nome: 'Limpador químico (Remox, ácido)', palavras: 'remox, acido, acido muriatico, desincrustante', unidade: 'L' },
  // equipamentos locados
  bomba: { nome: 'Bomba de concreto (locação)', palavras: 'bomba de concreto, bomba lanca, bomba estacionaria, bombeamento', unidade: 'h' },
  vibrador: { nome: 'Vibrador de concreto (locação)', palavras: 'vibrador, mangote', unidade: 'h' },
  betoneira: { nome: 'Betoneira (locação)', palavras: 'betoneira', unidade: 'h' },
  andaime: { nome: 'Andaime / balancim (locação)', palavras: 'andaime*, balancim, balancins, fachadeiro, plataforma suspensa, cadeirinha', unidade: 'm²·mês' },
  cacamba: { nome: 'Caçamba de entulho', palavras: 'cacamba*, entulho', unidade: 'm³' },
  martelete: { nome: 'Martelete / rompedor (locação)', palavras: 'martelete, rompedor, marreta eletrica', unidade: 'h' },
  lavadora: { nome: 'Lavadora de alta pressão (locação)', palavras: 'lavadora, hidrojateadora, jateadora, wap', unidade: 'h' },
  // ferramentas e materiais de consumo
  bucha: { nome: 'Bucha / escova de limpeza', palavras: 'bucha de limpeza, buchas de limpeza, bucha, buchas, escova, escovas', unidade: 'un' },
  tela: { nome: 'Tela galvanizada / de reforço', palavras: 'tela galvanizada, tela, telas', unidade: 'm²' },
  graute: { nome: 'Graute', palavras: 'graute, graut, grout', unidade: 'kg' },
  desempenadeira: { nome: 'Desempenadeira de aço', palavras: 'desempenadeira*, desempeno', unidade: 'un' },
  esmerilhadeira: { nome: 'Esmerilhadeira', palavras: 'esmerilhadeira*, lixadeira angular', unidade: 'un' },
  disco: { nome: 'Disco de corte', palavras: 'disco, discos, disco de corte, disco diamantado', unidade: 'un' },
  pistola: { nome: 'Pistola aplicadora', palavras: 'pistola, pistolas, aplicador de silicone', unidade: 'un' },
  broxa: { nome: 'Broxa / trincha / rolo', palavras: 'broxa, broxas, trincha, trinchas, rolo, rolos', unidade: 'un' },
  // proteção do trabalhador
  altura: { nome: 'Trabalho em altura (corda, cinto, talabarte)', palavras: 'corda, cinto, cinto paraquedista, talabarte*, trava quedas, travaquedas, mosquetao, mosquetoes, linha de vida', unidade: '' },
  epi: { nome: 'EPI e fardamento', palavras: 'epi, bota*, botina*, capacete*, fardamento*, farda*, uniforme*, camisa*, calca, calcas, luvas, luva de raspa, luva de vaqueta, luva nitrilica, luva latex, oculos, protetor auricular, abafador, mascara*, respirador*', unidade: '' },
};

/** Equipamentos que, se a planilha tiver um item próprio (ex.: 1.7 aluguel de andaime), vão para esse item. */
const ITEM_PROPRIO_DO_EQUIPAMENTO: Record<string, RegExp> = {
  andaime: /andaime|balancim|fachadeiro|plataforma suspensa/,
  altura: /andaime|balancim|fachadeiro|plataforma suspensa|linha de vida/,
  cacamba: /cacamba|entulho|remocao de material/,
  bomba: /bomba de concreto|bombeamento/,
  betoneira: /betoneira/,
};

/**
 * Composições de referência: que insumos cada serviço consome e quanto por unidade do serviço.
 * Valores médios de mercado (ordem de grandeza SINAPI/TCPO), editáveis em cada obra.
 * A primeira composição que casar com a descrição da etapa vale; `nao` exclui (ex.: remoção de rejunte não consome rejunte).
 */
export const COMPOSICOES: { servico: RegExp; nao?: RegExp; unidade: string; consumo: Record<string, number> }[] = [
  // andaime: m² de fachada ocupados por unidade do serviço (serviços em metro ocupam ~0,3 m² por m)
  { servico: /remocao de rejunt|raspagem de rejunt/, unidade: 'm2', consumo: { esmerilhadeira: 0.002, disco: 0.02, andaime: 1 } },
  { servico: /demolic|remoc|retirada|apicoamento/, unidade: 'm2', consumo: { cacamba: 0.03, martelete: 0.1, andaime: 1 } },
  { servico: /jato de alta|hidrojat|lavagem/, unidade: 'm2', consumo: { lavadora: 0.03, bucha: 0.005, andaime: 1 } },
  { servico: /ensaio|percuss/, unidade: '', consumo: {} },
  { servico: /chapisco/, unidade: 'm2', consumo: { cimento: 2.0, areia: 0.005, betoneira: 0.01, andaime: 1 } },
  { servico: /(emboco|reboco|massa unica).*\bcal\b.*areia|\bcal\b.*areia.*(emboco|reboco)/, nao: /cimento/, unidade: 'm2', consumo: { cimento: 4.0, cal: 5.0, areia: 0.025, betoneira: 0.03, andaime: 1 } },
  { servico: /emboco|reboco|massa unica/, unidade: 'm2', consumo: { cimento: 4.0, cal: 3.5, areia: 0.028, betoneira: 0.03, andaime: 1 } },
  { servico: /regulariza.*(ac ?i|colante|industrializad)/, unidade: 'm2', consumo: { colante: 8.0, desempenadeira: 0.005, andaime: 1 } },
  { servico: /regulariza|contrapiso/, unidade: 'm2', consumo: { cimento: 12.0, areia: 0.035, betoneira: 0.04 } },
  { servico: /alvenaria/, unidade: 'm2', consumo: { bloco: 13.5, cimento: 2.2, cal: 1.8, areia: 0.012, betoneira: 0.02, andaime: 1 } },
  { servico: /rejunt/, unidade: 'm2', consumo: { rejunte: 0.8, andaime: 1 } }, // antes de cerâmica: "repasse de rejunte em revestimento cerâmico"
  { servico: /assentamento|revestimento ceramico|ceramica|pastilha|porcelanato|azulejo/, unidade: 'm2', consumo: { ceramica: 1.1, colante: 5.0, rejunte: 0.8, andaime: 1 } },
  { servico: /junta/, unidade: 'm', consumo: { mastique: 0.08, delimitador: 1.05, andaime: 0.3 } },
  { servico: /silicone|vedacao de esquadria/, unidade: 'm', consumo: { silicone: 0.04, pistola: 0.005, andaime: 0.3 } },
  { servico: /trinca|fissura/, unidade: 'm', consumo: { tela: 0.3, graute: 3.0, epoxi: 0.3, andaime: 0.3 } },
  { servico: /hidrofug|silano|siloxano/, unidade: 'm2', consumo: { hidrofugante: 0.4, broxa: 0.01, andaime: 1 } },
  { servico: /textura/, unidade: 'm2', consumo: { textura: 1.5, selador: 0.1, andaime: 1 } },
  { servico: /massa corrida|emassamento/, unidade: 'm2', consumo: { massa: 1.0 } },
  { servico: /pintura/, unidade: 'm2', consumo: { tinta: 0.3, selador: 0.1, broxa: 0.01, andaime: 1 } },
  { servico: /impermeabiliz.*manta|manta asfalt/, unidade: 'm2', consumo: { manta: 1.15, primer: 0.4 } },
  { servico: /limpeza.*(remox|acid|quimic)/, unidade: 'm2', consumo: { limpador: 0.15, andaime: 1 } },
  { servico: /concreto usinado|lancamento de concreto|concretagem/, unidade: 'm3', consumo: { concreto: 1.05, bomba: 0.08, vibrador: 0.15 } },
  { servico: /concreto/, unidade: 'm3', consumo: { cimento: 350, areia: 0.6, brita: 0.8, betoneira: 0.6, vibrador: 0.15 } },
  { servico: /armac|armadura|\baco\b/, unidade: 'kg', consumo: { aco: 1.1, arame: 0.02 } },
];

const unidadeNorm = (u: string) =>
  normTxt(u)
    .replace(/²/g, '2')
    .replace(/³/g, '3')
    .replace(/[^a-z0-9]/g, '')
    .replace(/^ml$/, 'm');

/** Composição de referência de uma etapa (undefined = nenhuma reconhecida ou unidade diferente). */
export function composicaoDaEtapa(item: ItemOrcamento) {
  const d = normTxt(item.descricao).replace(/[^a-z0-9]+/g, ' ');
  const c = COMPOSICOES.find((x) => x.servico.test(d) && !(x.nao && x.nao.test(d)));
  if (!c || !Object.keys(c.consumo).length) return undefined;
  if (unidadeNorm(item.unidade) !== c.unidade) return undefined;
  return c;
}

/** Regras sugeridas pelas composições: um insumo → as etapas que o consomem, com o consumo por unidade. */
export function regrasSugeridas(obra: Obra): RegraInsumo[] {
  const existentes = new Set((obra.regrasInsumo ?? []).map((r) => normTxt(r.nome ?? r.insumo)));
  const porInsumo = new Map<string, Record<string, number>>();
  for (const i of obra.itens) {
    if (ehAdministracao(i) || !(i.quantidade > 0)) continue;
    const c = composicaoDaEtapa(i);
    if (!c) continue;
    for (const [ins, coef] of Object.entries(c.consumo)) {
      const m = porInsumo.get(ins) ?? {};
      m[i.id] = coef;
      porInsumo.set(ins, m);
    }
  }
  // EPI e fardamento acompanham a mão de obra: todos os serviços de execução, pelo valor produzido
  const execucao = obra.itens.filter((i) => !ehAdministracao(i) && i.quantidade > 0 && composicaoDaEtapa(i)).map((i) => i.id);
  if (execucao.length) porInsumo.set('epi', Object.fromEntries(execucao.map((id) => [id, 0])));
  // corda, cinto e talabarte acompanham o acesso (balancim/andaime): mesmas etapas do andaime
  const andaime = porInsumo.get('andaime');
  if (andaime) porInsumo.set('altura', Object.fromEntries(Object.keys(andaime).map((id) => [id, 0])));
  // equipamento com item próprio na planilha (ex.: aluguel de andaime) vai para esse item, onde está a receita dele
  for (const [ins, re] of Object.entries(ITEM_PROPRIO_DO_EQUIPAMENTO)) {
    const proprio = obra.itens.find((i) => i.quantidade > 0 && re.test(normTxt(i.descricao).replace(/[^a-z0-9]+/g, ' ')));
    if (proprio) porInsumo.set(ins, { [proprio.id]: 0 });
  }
  return [...porInsumo.entries()]
    .map(([ins, coef]) => ({ id: uid(), nome: INSUMOS[ins].nome, unidade: INSUMOS[ins].unidade, insumo: INSUMOS[ins].palavras, etapas: Object.keys(coef), coeficientes: Object.fromEntries(Object.entries(coef).filter(([, v]) => v > 0)) }))
    .filter((r) => !existentes.has(normTxt(r.nome)));
}

/** Despesas rateadas sem regra de insumo (material/outros), agrupadas pela primeira palavra da descrição. */
export function despesasSemRegra(obra: Obra, data: string) {
  const grupos = new Map<string, { palavra: string; exemplo: string; valor: number; qtd: number }>();
  for (const a of apropriarDespesas(obra, data)) {
    if (a.criterio === 'direta' || a.regra) continue;
    const c = a.lancamento.categoria;
    if (c !== 'material' && c !== 'outros') continue;
    const palavra = normTxt(a.lancamento.descricao).replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).find((w) => w.length >= 3) ?? '(sem descrição)';
    const g = grupos.get(palavra) ?? { palavra, exemplo: a.lancamento.descricao, valor: 0, qtd: 0 };
    g.valor += a.lancamento.valor;
    g.qtd++;
    grupos.set(palavra, g);
  }
  return [...grupos.values()].sort((x, y) => y.valor - x.valor);
}

/* ------------------------------------------------------------------ */
/* Índice de consumo real                                                */
/* ------------------------------------------------------------------ */

export interface IndiceInsumo {
  regra: RegraInsumo;
  valorComprado: number;
  /** Quantidade comprada (só despesas com quantidade informada). */
  qtdComprada: number;
  lancamentos: number;
  comQuantidade: number;
  /** Por etapa: quantidade executada até a data e consumo de referência. */
  etapas: { item: ItemOrcamento; executado: number; coef?: number }[];
  /** Consumo teórico = Σ executado × consumo de referência. */
  consumoTeorico: number;
  /** Índice real por unidade executada (só com uma etapa, ou várias na mesma unidade sem consumo definido). */
  indiceReal?: number;
  /** Comprado ÷ teórico (1,10 = 10% acima da referência: perda, estoque ou consumo maior). */
  fatorReal?: number;
  /** R$ do insumo por unidade executada. */
  custoPorUnidade?: number;
}

/** Comprado × executado de cada insumo até a data: o índice real que vai se atualizando a cada lançamento. */
export function indicesInsumo(obra: Obra, data: string): IndiceInsumo[] {
  const ap = apropriarDespesas(obra, data);
  return (obra.regrasInsumo ?? []).map((regra) => {
    const desp = ap.filter((a) => a.regra?.id === regra.id).map((a) => a.lancamento);
    const comQtd = desp.filter((l) => (l.quantidade ?? 0) > 0);
    const etapas = obra.itens
      .filter((i) => regra.etapas.includes(i.id))
      .map((item) => ({ item, executado: (executadoItem(obra, item.id, data) / 100) * item.quantidade, coef: regra.coeficientes?.[item.id] }));
    const consumoTeorico = etapas.reduce((s, e) => s + e.executado * (e.coef ?? 0), 0);
    const qtdComprada = comQtd.reduce((s, l) => s + (l.quantidade ?? 0), 0);
    const valorComprado = desp.reduce((s, l) => s + l.valor, 0);
    const execTotal = etapas.reduce((s, e) => s + e.executado, 0);
    const mesmaUn = new Set(etapas.map((e) => unidadeNorm(e.item.unidade))).size === 1;
    return {
      regra,
      valorComprado,
      qtdComprada,
      lancamentos: desp.length,
      comQuantidade: comQtd.length,
      etapas,
      consumoTeorico,
      indiceReal: qtdComprada > 0 && execTotal > 0 && mesmaUn ? qtdComprada / execTotal : undefined,
      fatorReal: qtdComprada > 0 && consumoTeorico > 0 ? qtdComprada / consumoTeorico : undefined,
      custoPorUnidade: valorComprado > 0 && execTotal > 0 && mesmaUn ? valorComprado / execTotal : undefined,
    };
  });
}
