import { uid } from './format';
import type { Apontamento, Fase, ItemOrcamento, Local, Obra } from './types';

/** Local com mapa de panos (fachada) ou área/ambiente comum. */
export const ehFachada = (l: Local) => (l.tipo ?? (l.prumadas > 1 || l.pavimentos > 1 ? 'fachada' : 'area')) === 'fachada';

/** Fases da etapa; sem fases cadastradas, a etapa é uma fase única. */
export function fasesDoItem(item: ItemOrcamento): Fase[] {
  const f = (item.fases ?? []).filter((x) => x.nome.trim() && x.peso > 0);
  return f.length ? f : [{ nome: '', peso: 100 }];
}

const mesmaFase = (a?: string, b?: string) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();


/** Serviço de administração / preliminares (ART, placa, mobilização, taxa, aluguel, seguro...)? */
export function ehAdministracao(item: ItemOrcamento): boolean {
  if (item.grupo) return item.grupo === 'administracao';
  if (/^1(\.|$)/.test(item.codigo.trim())) return true;
  return /administra|supervis|mobiliza|canteiro|\bart'?s?\b|placa de obra|seguro|aluguel|loca[çc][ãa]o mensal|tapume|sinaliza|ca[çc]amba|despesas indiretas/i.test(item.descricao);
}

/** Serviço que aparece no mapa da fachada: execução, ligado a pelo menos uma fachada. */
export function vaiNoMapa(obra: Obra, item: ItemOrcamento): boolean {
  if (ehAdministracao(item) || !(item.quantidade > 0)) return false; // etapa zerada sai do mapa
  const fachadas = new Set((obra.locais ?? []).filter(ehFachada).map((l) => l.id));
  return (item.locais ?? []).some((id) => fachadas.has(id));
}

/** Locais em que a etapa é executada (os que existem na obra). */
export function locaisDoItem(obra: Obra, item: ItemOrcamento): Local[] {
  const todos = obra.locais ?? [];
  const ids = new Set(item.locais ?? []);
  return todos.filter((l) => ids.has(l.id));
}

/**
 * Quantidade da etapa em cada local: a quantidade total da etapa é dividida
 * proporcionalmente à área de cada local em que ela é executada.
 */
export function quantidadePorLocal(obra: Obra, item: ItemOrcamento): Map<string, number> {
  const ls = locaisDoItem(obra, item);
  const areaTotal = ls.reduce((s, l) => s + (l.area || 0), 0);
  const mapa = new Map<string, number>();
  for (const l of ls) {
    mapa.set(l.id, areaTotal > 0 ? (item.quantidade * (l.area || 0)) / areaTotal : item.quantidade / ls.length);
  }
  return mapa;
}

/** Peso de um pano em "em execução" em relação a pronto. */
export const PESO_EXECUCAO = 0.5;

/** O pano existe nesta fachada (dentro da grade e não marcado como inexistente)? */
export function panoExiste(local: Local, prumada: number, nivel: number): boolean {
  if (prumada < 1 || prumada > Math.max(1, local.prumadas) || nivel < 1 || nivel > niveis(local)) return false;
  return !(local.inexistentes ?? []).includes(chavePano(prumada, nivel));
}

/** Soma dos pesos (largura × altura relativas) dos panos que existem. */
function somaPesosExistentes(local: Local): number {
  let s = 0;
  for (let p = 1; p <= Math.max(1, local.prumadas); p++)
    for (let v = 1; v <= niveis(local); v++) if (panoExiste(local, p, v)) s += fracaoPrumada(local, p) * fracaoPavimento(local, v);
  return s;
}

/** Número de panos que existem na fachada. */
export function panosExistentes(local: Local): number {
  let n = 0;
  for (let p = 1; p <= Math.max(1, local.prumadas); p++) for (let v = 1; v <= niveis(local); v++) if (panoExiste(local, p, v)) n++;
  return n;
}

/**
 * Quantidade de um pano: a quantidade da etapa no local, repartida pela área de cada pano
 * (largura da coluna × altura do nível) entre os panos que existem. Sem coluna/nível, o valor médio.
 */
export function qtdPorPano(obra: Obra, item: ItemOrcamento, local: Local, prumada?: number, pavimento?: number): number {
  const q = quantidadePorLocal(obra, item).get(local.id) ?? 0;
  if (!prumada || !pavimento) return q / Math.max(1, panosExistentes(local));
  if (!panoExiste(local, prumada, pavimento)) return 0;
  const soma = somaPesosExistentes(local);
  return soma > 0 ? (q * fracaoPrumada(local, prumada) * fracaoPavimento(local, pavimento)) / soma : 0;
}

/** Parte da largura do local que cabe a uma prumada (larguras informadas ou todas iguais). */
export function fracaoPrumada(local: Local, prumada?: number): number {
  const n = Math.max(1, local.prumadas);
  const L = local.larguras;
  if (prumada && L && L.length >= n) {
    const soma = L.slice(0, n).reduce((s, x) => s + (x || 0), 0);
    if (soma > 0) return (L[prumada - 1] || 0) / soma;
  }
  return 1 / n;
}

/** Número de linhas do mapa: pavimentos + platibanda (se houver). A platibanda é o nível `pavimentos + 1`. */
export const niveis = (local: Local) => Math.max(1, local.pavimentos) + ((local.platibanda ?? 0) > 0 ? 1 : 0);
export const ehPlatibanda = (local: Local, nivel: number) => (local.platibanda ?? 0) > 0 && nivel === Math.max(1, local.pavimentos) + 1;

/**
 * Altura de cada nível (pavimentos e platibanda). Sem alturas informadas, os pavimentos
 * contam iguais (1 cada) e a platibanda também conta como um nível igual.
 */
function alturasNiveis(local: Local): number[] {
  const n = Math.max(1, local.pavimentos);
  const A = local.alturas;
  const completas = !!A && A.length >= n && A.slice(0, n).every((x) => x > 0);
  const h = completas ? A!.slice(0, n) : Array.from({ length: n }, () => 1);
  if ((local.platibanda ?? 0) > 0) h.push(completas ? local.platibanda! : 1);
  return h;
}

/** Parte da altura do local que cabe a um nível (pavimento ou platibanda). */
export function fracaoPavimento(local: Local, pavimento?: number): number {
  const h = alturasNiveis(local);
  const soma = h.reduce((s, x) => s + x, 0);
  if (pavimento && pavimento >= 1 && pavimento <= h.length) return h[pavimento - 1] / soma;
  return 1 / h.length;
}

/** Quantidade de um conjunto de panos ("prumada-pavimento"). */
export function qtdDosPanos(obra: Obra, item: ItemOrcamento, local: Local, panos: string[]): number {
  return panos.reduce((s, k) => {
    const [p, v] = k.split('-').map(Number);
    return s + qtdPorPano(obra, item, local, p, v);
  }, 0);
}

/**
 * Quantidade de um registro do diário. Registros por panos são recalculados pelo
 * tamanho atual dos panos (assim, corrigir uma largura ou altura atualiza o avanço).
 */
export function quantidadeDoApontamento(obra: Obra, a: Apontamento): number {
  if (a.panos?.length && a.localId) {
    const local = (obra.locais ?? []).find((l) => l.id === a.localId);
    const item = obra.itens.find((i) => i.id === a.itemId);
    if (local && item) return qtdDosPanos(obra, item, local, a.panos) * (a.situacao === 'execucao' ? PESO_EXECUCAO : 1);
  }
  return a.quantidade;
}

/** Área dos panos que existem (largura × altura de cada um), quando larguras e alturas foram informadas. */
export function areaPelosPanos(local: Local): number | null {
  const L = local.larguras?.slice(0, local.prumadas) ?? [];
  const A = [...(local.alturas?.slice(0, local.pavimentos) ?? []), ...((local.platibanda ?? 0) > 0 ? [local.platibanda!] : [])];
  if (L.length < local.prumadas || A.length < niveis(local) || L.some((x) => !(x > 0)) || A.some((x) => !(x > 0))) return null;
  let s = 0;
  for (let p = 1; p <= local.prumadas; p++) for (let v = 1; v <= niveis(local); v++) if (panoExiste(local, p, v)) s += L[p - 1] * A[v - 1];
  return s;
}

export const chavePano = (prumada: number, pavimento: number) => `${prumada}-${pavimento}`;

export type EstadoPano = { situacao: 'pronto' | 'execucao'; data: string };

/** Situação de cada pano registrado (pronto vale mais que em execução; data = primeiro registro dessa situação). */
export function estadoPanos(obra: Obra, itemId: string, localId: string, ate?: string, fase?: string): Map<string, EstadoPano> {
  const mapa = new Map<string, EstadoPano>();
  for (const a of obra.apontamentos ?? []) {
    if (a.itemId !== itemId || a.localId !== localId || !a.panos || (ate && a.data > ate)) continue;
    if (fase !== undefined && a.fase && !mesmaFase(a.fase, fase)) continue;
    const sit: EstadoPano['situacao'] = a.situacao === 'execucao' ? 'execucao' : 'pronto';
    for (const p of a.panos) {
      const atual = mapa.get(p);
      if (!atual || (atual.situacao === 'execucao' && sit === 'pronto') || (atual.situacao === sit && a.data < atual.data)) mapa.set(p, { situacao: sit, data: a.data });
    }
  }
  return mapa;
}

/** Panos prontos de uma etapa num local, com a data em que ficaram prontos. */
export function panosExecutados(obra: Obra, itemId: string, localId: string, ate?: string, fase?: string): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const [k, e] of estadoPanos(obra, itemId, localId, ate, fase)) if (e.situacao === 'pronto') mapa.set(k, e.data);
  return mapa;
}

/**
 * Quantidade executada de uma etapa numa fase e num local (ou sem local).
 * Registros por quantidade se somam; registros por % acumulado valem o último.
 * Prevalece o maior dos dois, limitado à quantidade do local.
 */
function executadoFaseLocal(obra: Obra, item: ItemOrcamento, fase: string, localId: string | undefined, data: string, qtdRef: number): number {
  let soma = 0;
  let ultimo: Apontamento | null = null;
  for (const a of obra.apontamentos ?? []) {
    if (a.itemId !== item.id || a.data > data) continue;
    if ((a.localId ?? undefined) !== localId) continue;
    if (a.fase && !mesmaFase(a.fase, fase)) continue;
    if (a.panos?.length) continue; // panos são contados abaixo, cada pano uma vez só
    if (a.percentual != null) {
      if (!ultimo || a.data >= ultimo.data) ultimo = a;
    } else soma += a.quantidade;
  }
  const local = localId ? (obra.locais ?? []).find((l) => l.id === localId) : undefined;
  if (local) {
    for (const [k, e] of estadoPanos(obra, item.id, local.id, data, fase)) {
      const [p, v] = k.split('-').map(Number);
      soma += qtdPorPano(obra, item, local, p, v) * (e.situacao === 'execucao' ? PESO_EXECUCAO : 1);
    }
  }
  const porPct = ultimo ? (qtdRef * Math.min(100, Math.max(0, ultimo.percentual!))) / 100 : 0;
  return Math.min(qtdRef, Math.max(soma, porPct));
}

/** Avanço (0..100) de uma etapa num local e fase, pelo diário. */
export function avancoLocalFase(obra: Obra, item: ItemOrcamento, localId: string | undefined, fase: string, data: string): number {
  const qtdRef = localId ? quantidadePorLocal(obra, item).get(localId) ?? 0 : item.quantidade;
  if (qtdRef <= 0) return 0;
  return (executadoFaseLocal(obra, item, fase, localId, data, qtdRef) / qtdRef) * 100;
}

/** % executado pela produção registrada no diário (null se não há registros). */
export function percentualPorDiario(obra: Obra, item: ItemOrcamento, data: string): number | null {
  const aps = obra.apontamentos ?? [];
  if (!aps.some((a) => a.itemId === item.id && a.data <= data)) return null;
  if (item.quantidade <= 0) return null;
  const fases = fasesDoItem(item);
  const pesoTotal = fases.reduce((s, f) => s + f.peso, 0);
  const qpl = quantidadePorLocal(obra, item);
  let total = 0;
  for (const f of fases) {
    // registros sem local contam sobre a etapa inteira; com local, sobre a parte do local
    let exec = executadoFaseLocal(obra, item, f.nome, undefined, data, item.quantidade);
    for (const [lid, q] of qpl) exec += executadoFaseLocal(obra, item, f.nome, lid, data, q);
    total += (Math.min(item.quantidade, exec) / item.quantidade) * (f.peso / pesoTotal);
  }
  return Math.min(100, total * 100);
}

/** Quantidade equivalente executada (avanço × quantidade da etapa). */
export function quantidadeExecutada(obra: Obra, itemId: string, data: string): number {
  const item = obra.itens.find((i) => i.id === itemId);
  if (!item) return 0;
  return ((percentualPorDiario(obra, item, data) ?? 0) / 100) * item.quantidade;
}

/** Lista de pavimentos de cima para baixo, como o balancim desce. */
export function pavimentosDeCima(local: Local): number[] {
  const n = niveis(local);
  return Array.from({ length: n }, (_, k) => n - k);
}

/**
 * Cria o registro de produção a partir de um trecho de fachada:
 * prumada(s) e faixa de pavimentos. Panos já registrados são ignorados.
 */
export function apontamentoDeTrecho(
  obra: Obra,
  item: ItemOrcamento,
  local: Local,
  data: string,
  prumadas: number[],
  pavDe: number,
  pavAte: number,
  extra: { equipe?: string; observacao?: string; fase?: string; situacao?: 'execucao' } = {},
): { apontamento: Apontamento | null; repetidos: number } {
  // pula panos já prontos; em execução também pula os que já estão em execução
  const estados = estadoPanos(obra, item.id, local.id, undefined, extra.fase ?? '');
  const feitos = new Set([...estados].filter(([, e]) => e.situacao === 'pronto' || extra.situacao === 'execucao').map(([k]) => k));
  const [a, b] = pavDe <= pavAte ? [pavDe, pavAte] : [pavAte, pavDe];
  const panos: string[] = [];
  let repetidos = 0;
  for (const pr of prumadas) {
    if (pr < 1 || pr > local.prumadas) continue;
    for (let pv = Math.max(1, a); pv <= Math.min(niveis(local), b); pv++) {
      const k = chavePano(pr, pv);
      if (!panoExiste(local, pr, pv)) continue;
      if (feitos.has(k)) repetidos++;
      else panos.push(k);
    }
  }
  if (!panos.length) return { apontamento: null, repetidos };
  return {
    apontamento: {
      id: uid(),
      data,
      itemId: item.id,
      localId: local.id,
      quantidade: qtdDosPanos(obra, item, local, panos) * (extra.situacao === 'execucao' ? PESO_EXECUCAO : 1),
      panos,
      ...extra,
    },
    repetidos,
  };
}

/** Fachadas típicas para começar o cadastro de uma obra. */
export function locaisPadrao(pavimentos: number, areaFachada: number): Local[] {
  const base = (nome: string, area: number, prumadas: number): Local => ({ id: uid(), nome, tipo: 'fachada', area, pavimentos, prumadas });
  return [
    base('Fachada frente', areaFachada * 0.3, 6),
    base('Fachada fundos', areaFachada * 0.3, 6),
    base('Lateral esquerda', areaFachada * 0.2, 4),
    base('Lateral direita', areaFachada * 0.2, 4),
  ];
}

/** Lê números de prumadas como "3", "2,3", "1-4", "P3". */
export function lerPrumadas(txt: string): number[] {
  const out = new Set<number>();
  for (const parte of String(txt ?? '').split(/[;,/e]+/)) {
    const m = parte.match(/(\d+)\s*(?:-|a|até)\s*(\d+)/i);
    if (m) {
      for (let k = Number(m[1]); k <= Number(m[2]); k++) out.add(k);
    } else {
      const n = parte.match(/\d+/);
      if (n) out.add(Number(n[0]));
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** Modelos de fases para os serviços mais comuns (pesos em %). */
export const FASES_PADRAO: Record<string, Fase[]> = {
  'Impermeabilização com manta': [
    { nome: 'Regularização / preparo', peso: 20 },
    { nome: 'Primer', peso: 10 },
    { nome: 'Manta', peso: 55 },
    { nome: 'Teste de estanqueidade', peso: 5 },
    { nome: 'Proteção mecânica', peso: 10 },
  ],
  'Impermeabilização cimentícia / cristalização': [
    { nome: 'Limpeza e apicoamento', peso: 25 },
    { nome: 'Tratamento de fissuras', peso: 20 },
    { nome: 'Aplicação (demãos)', peso: 45 },
    { nome: 'Cura e teste', peso: 10 },
  ],
  'Pintura': [
    { nome: 'Preparo / lixamento', peso: 25 },
    { nome: 'Selador / massa', peso: 25 },
    { nome: 'Acabamento (demãos)', peso: 50 },
  ],
  'Revestimento cerâmico / piso': [
    { nome: 'Remoção', peso: 15 },
    { nome: 'Regularização', peso: 20 },
    { nome: 'Assentamento', peso: 50 },
    { nome: 'Rejunte e limpeza', peso: 15 },
  ],
  'Reforma de ambiente (guarita, banheiro...)': [
    { nome: 'Demolição', peso: 10 },
    { nome: 'Alvenaria / estrutura', peso: 25 },
    { nome: 'Instalações elétricas e hidráulicas', peso: 20 },
    { nome: 'Revestimentos e piso', peso: 25 },
    { nome: 'Pintura e acabamentos', peso: 20 },
  ],
};
