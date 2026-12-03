import * as XLSX from 'xlsx';
import { toISO, uid } from './format';
import type { MarcaImportacao, Apontamento, CondicaoDia, ItemOrcamento, Lancamento, Medicao, Obra, RegistroDia, TipoExecucao } from './types';
import { apontamentoDeTrecho, ehFachada, fasesDoItem, lerPrumadas } from './producao';
import { salvarArquivo } from './plataforma';

export type TipoImportacao = 'orcamento' | 'andamento' | 'financeiro' | 'diario';

type Linha = Record<string, unknown>;

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();

/** Procura o valor da primeira coluna cujo cabeçalho contém algum dos apelidos. */
function campo(l: Linha, apelidos: string[]): unknown {
  const chaves = Object.keys(l);
  for (const ap of apelidos) {
    const k = chaves.find((c) => norm(c) === ap);
    if (k !== undefined) return l[k];
  }
  for (const ap of apelidos) {
    if (ap.length <= 3) continue; // apelidos curtos só valem por igualdade exata
    const k = chaves.find((c) => norm(c).includes(ap));
    if (k !== undefined) return l[k];
  }
  return undefined;
}

export function paraNumero(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v == null) return 0;
  let s = String(v).trim().replace(/[R$\s%]/g, '');
  if (!s) return 0;
  const negativo = /^\(.*\)$/.test(s) || s.startsWith('-');
  s = s.replace(/[()-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? (negativo ? -n : n) : 0;
}

export function paraData(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) return toISO(v);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v);
    if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) {
    const ano = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${ano}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return '';
}

/** Número da linha no Excel (o SheetJS guarda o índice em __rowNum__). */
function linhaExcel(l: Linha, k: number): number {
  const x = l as { __rowNum__?: number; __linha?: number };
  if (typeof x.__linha === 'number') return x.__linha;
  return typeof x.__rowNum__ === 'number' ? x.__rowNum__ + 1 : k + 2;
}

function texto(v: unknown): string {
  return v == null ? '' : String(v).trim();
}

function paraExecucao(v: unknown): TipoExecucao {
  const s = norm(texto(v));
  if (s.includes('mist') || (s.includes('propri') && s.includes('terc'))) return 'mista';
  if (s.includes('terc') || s.includes('sub') || s.includes('empreit')) return 'terceirizada';
  return 'propria';
}

export async function lerPlanilha(arquivo: File, aba?: RegExp): Promise<Linha[]> {
  const wb = XLSX.read(await arquivo.arrayBuffer(), { type: 'array', cellDates: true });
  const nome = (aba && wb.SheetNames.find((n) => aba.test(norm(n)))) || wb.SheetNames[0];
  return linhasDaAba(wb.Sheets[nome]);
}

/**
 * Planilha financeira: lê a aba de despesas e a de receitas (pelo nome da aba).
 * Linhas da aba "Receitas"/"Recebimentos"/"Entradas" viram receita; das abas de despesas/custos, despesa.
 * Com uma aba só (ou nenhuma reconhecida), lê a primeira e o tipo vem das colunas.
 */
export async function lerPlanilhaFinanceira(arquivo: File): Promise<{ linhas: Linha[]; abas: string[] }> {
  const wb = XLSX.read(await arquivo.arrayBuffer(), { type: 'array', cellDates: true });
  const ehReceita = (n: string) => /receit|recebiment|faturament|credito|^entradas?$/.test(norm(n).trim());
  const ehDespesa = (n: string) => /despes|custo|saida|pagament|gasto|apropria|materia|mao de obra|compra|debito/.test(norm(n));
  const rec = wb.SheetNames.filter(ehReceita);
  const desp = wb.SheetNames.filter((n) => !ehReceita(n) && ehDespesa(n));
  const usar: [string, Lancamento['tipo'] | undefined][] =
    rec.length || desp.length
      ? [...desp.map((n): [string, Lancamento['tipo']] => [n, 'despesa']), ...rec.map((n): [string, Lancamento['tipo']] => [n, 'receita'])]
      : [[wb.SheetNames[0], undefined]];
  // a primeira aba é a principal (ex.: "Plan1" com as despesas): entra sempre, se ainda não entrou
  if (rec.length && !ehReceita(wb.SheetNames[0]) && !desp.includes(wb.SheetNames[0])) usar.unshift([wb.SheetNames[0], undefined]);
  const linhas: Linha[] = [];
  for (const [nome, tipo] of usar)
    linhasDaAba(wb.Sheets[nome]).forEach((l, k) => {
      const base = { ...l, __aba: nome, __linha: linhaExcel(l, k) };
      linhas.push(tipo ? { ...base, __tipo: tipo } : base);
    });
  return { linhas, abas: usar.map(([n]) => n) };
}

/** Lê as abas "Produção" e "Dias" do RDO (se existirem). */
export async function lerRdo(arquivo: File): Promise<{ producao: Linha[]; dias: Linha[] }> {
  const wb = XLSX.read(await arquivo.arrayBuffer(), { type: 'array', cellDates: true });
  const achar = (re: RegExp) => wb.SheetNames.find((n) => re.test(norm(n)));
  const abaProd = achar(/produc/) ?? (achar(/^dias?$/) ? undefined : wb.SheetNames[0]);
  const abaDias = achar(/^dias?$|condic|clima/);
  return {
    producao: abaProd ? linhasDaAba(wb.Sheets[abaProd]) : [],
    dias: abaDias ? linhasDaAba(wb.Sheets[abaDias]) : [],
  };
}

function linhasDaAba(ws: XLSX.WorkSheet): Linha[] {
  // Detecta a linha de cabeçalho: a primeira com pelo menos 3 células de texto.
  const matriz = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
  let idx = matriz.findIndex((r) => r.filter((c) => typeof c === 'string' && c.trim()).length >= 3);
  if (idx < 0) idx = 0;
  return XLSX.utils.sheet_to_json<Linha>(ws, { range: idx, defval: '' });
}

/** Localiza a etapa pelo código ou pela descrição. */
function acharItem(obra: Obra, ref: unknown): ItemOrcamento | undefined {
  const r = texto(ref);
  if (!r) return undefined;
  const n = norm(r);
  return (
    obra.itens.find((i) => i.codigo && norm(i.codigo) === n) ??
    obra.itens.find((i) => norm(i.descricao) === n) ??
    obra.itens.find((i) => n.length > 3 && norm(i.descricao).includes(n))
  );
}

export interface ResultadoImportacao<T> {
  registros: T[];
  avisos: string[];
}

export function importarOrcamento(linhas: Linha[]): ResultadoImportacao<ItemOrcamento> {
  const avisos: string[] = [];
  const registros: ItemOrcamento[] = [];
  linhas.forEach((l, k) => {
    const descricao = texto(campo(l, ['descricao', 'servico', 'etapa', 'discriminacao']));
    if (!descricao) return;
    const quantidade = paraNumero(campo(l, ['quantidade', 'quant', 'qtd', 'qtde']));
    const precoUnitario = paraNumero(campo(l, ['preco unitario', 'valor unitario', 'pu', 'preco unit', 'unitario venda']));
    const precoTotal = paraNumero(campo(l, ['preco total', 'valor total', 'total venda']));
    const custoUnitario = paraNumero(campo(l, ['custo unitario', 'custo unit', 'cu']));
    const custoTotal = paraNumero(campo(l, ['custo total', 'custo previsto', 'custo']));
    const q = quantidade || 1;
    const pu = precoUnitario || precoTotal / q;
    const cu = custoUnitario || custoTotal / q;
    const inicio = paraData(campo(l, ['inicio previsto', 'inicio', 'data inicio']));
    const fim = paraData(campo(l, ['fim previsto', 'termino', 'fim', 'data fim', 'conclusao']));
    if (!inicio || !fim) avisos.push(`Linha ${linhaExcel(l, k)}: "${descricao}" sem datas de início/fim — ajuste no cronograma.`);
    registros.push({
      id: uid(),
      codigo: texto(campo(l, ['codigo', 'cod', 'item'])),
      descricao,
      unidade: texto(campo(l, ['unidade', 'und', 'un'])),
      quantidade: q,
      precoUnitario: pu,
      custoUnitario: cu,
      execucao: paraExecucao(campo(l, ['execucao', 'tipo execucao', 'tipo'])),
      responsavel: texto(campo(l, ['responsavel', 'empresa', 'fornecedor', 'equipe', 'terceirizado'])),
      inicioPrevisto: inicio,
      fimPrevisto: fim,
    });
  });
  return { registros, avisos };
}

export function importarAndamento(obra: Obra, linhas: Linha[]): ResultadoImportacao<Medicao> {
  const avisos: string[] = [];
  const registros: Medicao[] = [];
  linhas.forEach((l, k) => {
    const ref = campo(l, ['codigo', 'cod', 'etapa', 'item', 'servico', 'descricao']);
    const item = acharItem(obra, ref) ?? acharItem(obra, campo(l, ['descricao', 'servico', 'etapa']));
    const data = paraData(campo(l, ['data', 'dia', 'data medicao']));
    let p = paraNumero(campo(l, ['% acumulado', 'acumulado', 'percentual', '%', 'avanco', 'executado']));
    if (!texto(ref)) return;
    if (!item) {
      avisos.push(`Linha ${linhaExcel(l, k)}: etapa "${texto(ref)}" não encontrada na planilha orçamentária.`);
      return;
    }
    if (!data) {
      avisos.push(`Linha ${linhaExcel(l, k)}: data inválida.`);
      return;
    }
    if (p > 0 && p <= 1 && !String(campo(l, ['%', 'percentual']) ?? '').includes('%')) p = p * 100;
    registros.push({
      id: uid(),
      data,
      itemId: item.id,
      percentual: Math.min(100, Math.max(0, p)),
      observacao: texto(campo(l, ['observacao', 'obs', 'comentario'])),
    });
  });
  return { registros, avisos };
}

/** Aba "Dias" do RDO: uma linha por dia com clima, efetivo e paralisações. */
export function importarDias(linhas: Linha[]): ResultadoImportacao<RegistroDia> {
  const avisos: string[] = [];
  const registros: RegistroDia[] = [];
  linhas.forEach((l, k) => {
    const dataBruta = campo(l, ['data', 'dia']);
    if (!texto(dataBruta)) return;
    const data = paraData(dataBruta);
    if (!data) {
      avisos.push(`Dias, linha ${linhaExcel(l, k)}: data inválida.`);
      return;
    }
    const cond = norm(texto(campo(l, ['condicao', 'condicao do dia', 'praticabilidade'])));
    const condicao: CondicaoDia = cond.includes('impratic') ? 'impraticavel' : cond.includes('parcial') ? 'parcial' : 'praticavel';
    registros.push({
      id: uid(),
      data,
      responsavel: texto(campo(l, ['responsavel', 'encarregado', 'preenchido por'])),
      climaManha: texto(campo(l, ['clima manha', 'manha'])),
      climaTarde: texto(campo(l, ['clima tarde', 'tarde'])),
      condicao,
      efetivoProprio: paraNumero(campo(l, ['efetivo proprio', 'proprio'])),
      efetivoTerceirizado: paraNumero(campo(l, ['efetivo terceirizado', 'terceirizado', 'terceiros'])),
      horasParadas: paraNumero(campo(l, ['horas paradas', 'horas de paralisacao', 'paradas'])),
      motivoParalisacao: texto(campo(l, ['motivo da paralisacao', 'motivo'])),
      ocorrencias: texto(campo(l, ['ocorrencias', 'observacoes', 'observacao', 'obs'])),
    });
  });
  return { registros, avisos };
}

/** Gera o RDO em Excel já com as etapas e locais desta obra. */
export function baixarRdoDaObra(obra: Obra) {
  const wb = XLSX.utils.book_new();
  const prod = XLSX.utils.aoa_to_sheet([
    [`RDO – Produção do dia · ${obra.nome}`],
    ['Uma linha por serviço. Informe a quantidade feita no dia, OU o % concluído acumulado, OU (em fachada) a prumada + pavimentos.'],
    [],
    ['Data', 'Etapa (código)', 'Local', 'Fase', 'Prumada', 'Pavimento inicial', 'Pavimento final', 'Quantidade', '% concluído (acumulado)', 'Equipe', 'Observação'],
  ]);
  prod['!cols'] = [12, 14, 20, 22, 10, 12, 12, 12, 14, 22, 40].map((wch) => ({ wch }));
  const dias = XLSX.utils.aoa_to_sheet([
    [`RDO – Condições do dia · ${obra.nome}`],
    ['Uma linha por dia. Condição: Praticável, Parcialmente praticável ou Impraticável.'],
    [],
    ['Data', 'Responsável', 'Clima manhã', 'Clima tarde', 'Condição', 'Efetivo próprio', 'Efetivo terceirizado', 'Horas paradas', 'Motivo da paralisação', 'Ocorrências'],
  ]);
  dias['!cols'] = [12, 20, 14, 14, 22, 14, 18, 12, 24, 50].map((wch) => ({ wch }));
  const cad = XLSX.utils.aoa_to_sheet([
    ['Cadastro da obra (consulta)'],
    [],
    ['Código', 'Etapa', 'Unidade', 'Locais', 'Fases (peso %)'],
    ...obra.itens.map((i) => [
      i.codigo,
      i.descricao,
      i.unidade,
      (obra.locais ?? []).filter((l) => (i.locais ?? []).includes(l.id)).map((l) => l.nome).join(', '),
      (i.fases ?? []).map((f) => `${f.nome} (${f.peso}%)`).join('; '),
    ]),
    [],
    ['Local', 'Tipo', 'Pavimentos', 'Prumadas'],
    ...(obra.locais ?? []).map((l) => [l.nome, ehFachada(l) ? 'Fachada' : 'Área / ambiente', ehFachada(l) ? l.pavimentos : '', ehFachada(l) ? l.prumadas : '']),
  ]);
  cad['!cols'] = [{ wch: 10 }, { wch: 45 }, { wch: 10 }, { wch: 50 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, prod, 'Produção');
  XLSX.utils.book_append_sheet(wb, dias, 'Dias');
  XLSX.utils.book_append_sheet(wb, cad, 'Cadastro');
  return salvarArquivo(`RDO-${(obra.numeroContrato || obra.nome).replace(/[^\w-]+/g, '_').slice(0, 40)}.xlsx`, XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}

const MAPA_CATEGORIA: [string, Lancamento['categoria']][] = [
  ['propri', 'mao_obra_propria'],
  ['folha', 'mao_obra_propria'],
  ['salario', 'mao_obra_propria'],
  ['mao de obra', 'mao_obra_propria'],
  ['terc', 'terceirizado'],
  ['empreit', 'terceirizado'],
  ['subcontrat', 'terceirizado'],
  ['material', 'material'],
  ['equip', 'equipamento'],
  ['andaime', 'equipamento'],
  ['locacao', 'equipamento'],
  ['admin', 'administrativo'],
  ['imposto', 'impostos'],
  ['taxa', 'impostos'],
  ['medicao', 'medicao'],
  ['adiant', 'adiantamento'],
];

export function importarFinanceiro(obra: Obra, linhas: Linha[]): ResultadoImportacao<Lancamento> {
  const avisos: string[] = [];
  const registros: Lancamento[] = [];
  linhas.forEach((l, k) => {
    const data = paraData(campo(l, ['data', 'vencimento', 'pagamento', 'dia']));
    let valor = paraNumero(campo(l, ['valor total', 'vl total', 'vlr total', 'valor', 'montante', 'total']));
    const entrada = paraNumero(campo(l, ['entrada', 'receita', 'credito', 'recebido']));
    const saida = paraNumero(campo(l, ['saida', 'despesa', 'debito', 'pago']));
    const tipoTxt = norm(texto(campo(l, ['tipo', 'natureza', 'operacao'])));
    const tipoAba = (l as Record<string, unknown>).__tipo as Lancamento['tipo'] | undefined;
    let tipo: Lancamento['tipo'];
    if (tipoAba) {
      // a aba manda: na aba de receitas tudo é receita (valor na coluna Valor, Recebido, Entrada...)
      tipo = tipoAba;
      if (!valor) valor = tipoAba === 'receita' ? entrada || paraNumero(campo(l, ['valor recebido', 'valor liquido', 'liquido'])) : saida;
    } else if (entrada && !valor) {
      valor = entrada;
      tipo = 'receita';
    } else if (saida && !valor) {
      valor = saida;
      tipo = 'despesa';
    } else if (tipoTxt.includes('rec') || tipoTxt.includes('entr') || tipoTxt.includes('cred')) tipo = 'receita';
    else if (tipoTxt.includes('desp') || tipoTxt.includes('said') || tipoTxt.includes('deb') || tipoTxt.includes('cust')) tipo = 'despesa';
    else tipo = 'despesa';
    // insumo: quantidade comprada e unidade (para o índice de consumo real); valor = qtd × unitário se faltar o total
    const qtd = paraNumero(campo(l, ['quantidade', 'qtd', 'qtde', 'quant']));
    const unit = paraNumero(campo(l, ['valor unitario', 'preco unitario', 'vl unitario', 'vlr unitario', 'unitario', 'preco']));
    if (tipo === 'despesa' && qtd > 0 && unit > 0 && (!valor || Math.abs(valor - unit) < 0.005)) valor = qtd * unit;
    valor = Math.abs(valor);
    if (!valor) return;
    if (!data) {
      avisos.push(`Linha ${linhaExcel(l, k)}: data inválida — lançamento ignorado.`);
      return;
    }
    const catTxt = norm(texto(campo(l, ['categoria', 'centro de custo', 'classificacao', 'grupo'])));
    let categoria: Lancamento['categoria'] = tipo === 'receita' ? 'medicao' : 'outros';
    if (tipo === 'receita' && /sinal|adiant|entrada/.test(norm(texto(campo(l, ['descricao', 'historico', 'parcela', 'referencia']))))) categoria = 'adiantamento';
    for (const [chave, cat] of MAPA_CATEGORIA) {
      if (catTxt.includes(chave)) {
        categoria = cat;
        break;
      }
    }
    // sem coluna de categoria: tenta pela descrição (decide se o rateio vai para execução ou administração)
    if (tipo === 'despesa' && !catTxt) {
      const d = norm(texto(campo(l, ['descricao', 'historico', 'discriminacao', 'insumo', 'produto', 'material'])));
      if (/andaime|balancim|locacao|aluguel|equipament/.test(d)) categoria = 'equipamento';
      else if (/folha|salario|diaria|mao de obra|encarg|vale transporte|alimentacao/.test(d)) categoria = 'mao_obra_propria';
      else if (/empreit|subcontrat|terceir/.test(d)) categoria = 'terceirizado';
      else if (/imposto|iss\b|inss|taxa|art\b/.test(d)) categoria = 'impostos';
      else if (/administra|escritorio|combustivel|telefone/.test(d)) categoria = 'administrativo';
      else if (d) categoria = 'material';
    }
    const refEtapa = campo(l, ['etapa', 'codigo', 'item', 'servico']);
    const item = acharItem(obra, refEtapa);
    if (texto(refEtapa) && !item) avisos.push(`Linha ${linhaExcel(l, k)}: etapa "${texto(refEtapa)}" não encontrada — lançado sem etapa.`);
    registros.push({
      id: uid(),
      data,
      tipo,
      itemId: item?.id,
      categoria,
      descricao: texto(campo(l, ['descricao', 'historico', 'insumo', 'produto', 'material', 'fornecedor', 'favorecido', 'obs'])),
      valor,
      ...(tipo === 'despesa' && qtd > 0 ? { quantidade: qtd, unidade: texto(campo(l, ['unidade', 'un', 'und', 'unid'])) || undefined } : {}),
      ...(typeof (l as Record<string, unknown>).__aba === 'string' ? { origem: { aba: String((l as Record<string, unknown>).__aba), linha: linhaExcel(l, k) } } : {}),
    });
  });
  return { registros, avisos };
}

/**
 * Diário de obra: cada linha diz o que foi feito, onde e quanto.
 * Pode trazer a quantidade (m², m...) OU o trecho da fachada (prumada + pavimentos).
 */
export function importarDiario(obra: Obra, linhas: Linha[]): ResultadoImportacao<Apontamento> {
  const avisos: string[] = [];
  const registros: Apontamento[] = [];
  const locais = obra.locais ?? [];
  // Obra "temporária" que vai acumulando os registros, para não contar o mesmo pano duas vezes.
  let atual: Obra = { ...obra, apontamentos: [...(obra.apontamentos ?? [])] };
  linhas.forEach((l, k) => {
    const ref = campo(l, ['codigo', 'cod', 'etapa', 'servico', 'item']);
    if (!texto(ref)) return;
    const item = acharItem(obra, ref) ?? acharItem(obra, campo(l, ['descricao', 'servico', 'etapa']));
    if (!item) {
      avisos.push(`Linha ${linhaExcel(l, k)}: etapa "${texto(ref)}" não encontrada na planilha orçamentária.`);
      return;
    }
    const data = paraData(campo(l, ['data', 'dia']));
    if (!data) {
      avisos.push(`Linha ${linhaExcel(l, k)}: data inválida.`);
      return;
    }
    const localTxt = norm(texto(campo(l, ['local', 'fachada', 'area', 'ambiente'])));
    const local = localTxt
      ? locais.find((x) => norm(x.nome) === localTxt) ?? locais.find((x) => norm(x.nome).includes(localTxt) || localTxt.includes(norm(x.nome)))
      : undefined;
    if (localTxt && !local) avisos.push(`Linha ${linhaExcel(l, k)}: local "${texto(campo(l, ['local', 'fachada']))}" não cadastrado — registrado sem local.`);
    const equipe = texto(campo(l, ['equipe', 'encarregado', 'responsavel']));
    const observacao = texto(campo(l, ['observacao', 'obs', 'ocorrencia']));
    const prumadas = lerPrumadas(texto(campo(l, ['prumada', 'balancim', 'pano', 'coluna'])));
    // "Platibanda" na coluna de pavimento = nível acima do último pavimento
    const pav = (v: unknown) => (/platib/i.test(texto(v)) && local && (local.platibanda ?? 0) > 0 ? local.pavimentos + 1 : paraNumero(v));
    const pavDe = pav(campo(l, ['pavimento inicial', 'pav inicial', 'do pavimento', 'de pav', 'pavimento de', 'de']));
    const pavAte = pav(campo(l, ['pavimento final', 'pav final', 'ate o pavimento', 'ate pav', 'pavimento ate', 'ate']));
    const qtd = paraNumero(campo(l, ['quantidade', 'qtd', 'qtde', 'producao']));
    const pctBruto = campo(l, ['% concluido', '% acumulado', 'percentual', 'concluido', '% executado']);
    let pct: number | undefined = texto(pctBruto) ? paraNumero(pctBruto) : undefined;
    if (pct !== undefined && pct > 0 && pct <= 1 && typeof pctBruto === 'number') pct *= 100; // célula formatada como %

    // Fase: precisa existir na etapa (quando a etapa tem fases)
    const faseTxt = texto(campo(l, ['fase', 'etapa do servico', 'camada']));
    let fase: string | undefined;
    if (faseTxt) {
      const achada = fasesDoItem(item).find((f) => f.nome && (norm(f.nome) === norm(faseTxt) || norm(f.nome).includes(norm(faseTxt))));
      if (!achada) {
        avisos.push(`Linha ${linhaExcel(l, k)}: fase "${faseTxt}" não cadastrada na etapa ${item.codigo} — linha ignorada.`);
        return;
      }
      fase = achada.nome;
    }

    let novo: Apontamento | null = null;
    if (local && ehFachada(local) && prumadas.length && (pavDe || pavAte)) {
      const sit = norm(texto(campo(l, ['situacao', 'status', 'estado'])));
      const situacao = /execu|andamento|iniciad/.test(sit) ? ('execucao' as const) : undefined;
      const r = apontamentoDeTrecho(atual, item, local, data, prumadas, pavDe || pavAte, pavAte || pavDe, { equipe, observacao, fase, situacao });
      if (r.repetidos) avisos.push(`Linha ${linhaExcel(l, k)}: ${r.repetidos} pano(s) já estavam registrados e não foram contados de novo.`);
      novo = r.apontamento;
    } else if (qtd > 0) {
      novo = { id: uid(), data, itemId: item.id, localId: local?.id, fase, quantidade: qtd, equipe, observacao };
    } else if (pct !== undefined) {
      novo = { id: uid(), data, itemId: item.id, localId: local?.id, fase, quantidade: 0, percentual: Math.min(100, Math.max(0, pct)), equipe, observacao };
    } else {
      avisos.push(`Linha ${linhaExcel(l, k)}: sem quantidade, % concluído ou trecho (prumada e pavimentos) — ignorada.`);
    }
    if (novo) {
      registros.push(novo);
      atual = { ...atual, apontamentos: [...(atual.apontamentos ?? []), novo] };
    }
  });
  return { registros, avisos };
}

export function baixarModelo(tipo: TipoImportacao) {
  const modelos: Record<TipoImportacao, (string | number)[][]> = {
    diario: [
      ['Data', 'Etapa', 'Local', 'Prumada', 'Pavimento inicial', 'Pavimento final', 'Quantidade', 'Equipe', 'Observação'],
      ['02/12/2026', '2.1', 'Fachada frente', '3', 12, 8, '', 'Equipe João', 'Lavagem concluída na prumada 3'],
      ['02/12/2026', '4.2', 'Lateral esquerda', '1-2', 15, 13, '', 'Equipe Marcos', 'Textura aplicada'],
      ['02/12/2026', '3.1', 'Cobertura', '', '', '', 85, 'ImperTec', 'Manta aplicada (m²)'],
    ],
    orcamento: [
      ['Código', 'Descrição', 'Unidade', 'Quantidade', 'Preço unitário', 'Custo unitário', 'Execução', 'Responsável', 'Início', 'Fim'],
      ['1.1', 'Mobilização e canteiro', 'vb', 1, 25000, 18000, 'Própria', 'Equipe João', '01/12/2026', '15/12/2026'],
      ['2.1', 'Impermeabilização da cobertura', 'm²', 500, 160, 115, 'Terceirizada', 'ImperTec', '10/12/2026', '30/01/2027'],
    ],
    andamento: [
      ['Data', 'Código', 'Etapa', '% Acumulado', 'Observação'],
      ['20/12/2026', '1.1', 'Mobilização e canteiro', 100, ''],
      ['20/12/2026', '2.1', 'Impermeabilização da cobertura', 15, 'Início da manta'],
    ],
    financeiro: [
      ['Data', 'Etapa', 'Categoria', 'Descrição', 'Quantidade', 'Unidade', 'Valor'],
      ['05/12/2026', '', 'Material', 'Rejunte cinza', 100, 'kg', 450],
      ['06/12/2026', '', 'Material', 'Hidrofugante silano-siloxano', 36, 'L', 1980],
      ['08/12/2026', '', 'Equipamento', 'Locação balancim dezembro', 6, 'un', 5000],
      ['10/12/2026', '2.8', 'Terceirizado', 'Empreiteiro juntas – 1ª quinzena', '', '', 3200],
      ['12/12/2026', '', 'Material', 'Bota, capacete e fardamento', '', '', 900],
    ],
  };
  const ws = XLSX.utils.aoa_to_sheet(modelos[tipo]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, tipo === 'financeiro' ? 'Despesas' : 'Dados');
  if (tipo === 'financeiro')
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Data', 'Descrição', 'Valor'],
        ['15/04/2026', 'Sinal', 70000],
        ['15/12/2026', 'Parcela 01/20', 23150],
      ]),
      'Receitas',
    );
  return salvarArquivo(`modelo-${tipo}.xlsx`, XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}

// ---------------- Importação incremental da planilha financeira ----------------

/** Conteúdo da linha (sem os campos internos), para reconhecê-la na próxima versão da planilha. */
export function assinaturaLinha(l: Linha): string {
  return JSON.stringify(
    Object.entries(l)
      .filter(([k]) => !k.startsWith('__'))
      .map(([k, v]) => [norm(k).trim(), v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.trim() : v]),
  );
}

const chaveLanc = (l: Lancamento) => `${l.data}|${l.tipo}|${l.valor.toFixed(2)}|${norm(l.descricao).trim()}`;

/** Remove os registros que já existem no aplicativo, contando repetições (duas compras iguais no mesmo dia valem duas). */
function semRepetir(existentes: Lancamento[], registros: Lancamento[]): { novos: Lancamento[]; repetidos: number } {
  const cont = new Map<string, number>();
  for (const l of existentes) cont.set(chaveLanc(l), (cont.get(chaveLanc(l)) ?? 0) + 1);
  const novos: Lancamento[] = [];
  for (const r of registros) {
    const k = chaveLanc(r);
    const n = cont.get(k) ?? 0;
    if (n > 0) cont.set(k, n - 1);
    else novos.push(r);
  }
  return { novos, repetidos: registros.length - novos.length };
}

/** Lançamento já computado cuja linha mudou na planilha. */
export interface Alteracao {
  atual: Lancamento;
  novo: Lancamento;
  campos: string[];
}

/** O que a conferência das linhas já computadas encontrou numa aba. */
export interface RevisaoAba {
  aba: string;
  alterados: Alteracao[];
  /** Linhas novas que apareceram no meio das já computadas (acima do marcador). */
  incluidos: Lancamento[];
  /** Lançamentos importados antes que não estão mais na planilha. */
  removidos: Lancamento[];
}

export interface ResultadoIncremental {
  novos: Lancamento[];
  avisos: string[];
  marcas: Record<string, MarcaImportacao>;
  revisao: RevisaoAba[];
  /** Lançamentos que continuam iguais mas mudaram de linha: atualiza só a origem. */
  linhasMudaram: Map<string, number>;
}

const ROTULO_CAMPO: [keyof Lancamento, string][] = [
  ['data', 'data'],
  ['tipo', 'tipo'],
  ['valor', 'valor'],
  ['descricao', 'descrição'],
  ['quantidade', 'quantidade'],
  ['unidade', 'unidade'],
  ['categoria', 'categoria'],
];

function camposDiferentes(a: Lancamento, b: Lancamento): string[] {
  return ROTULO_CAMPO.filter(([k]) => {
    const x = a[k];
    const y = b[k];
    if (k === 'valor' || k === 'quantidade') return Math.abs(Number(x ?? 0) - Number(y ?? 0)) > 0.005;
    if (k === 'descricao' || k === 'unidade') return norm(String(x ?? '')).trim() !== norm(String(y ?? '')).trim();
    return (x ?? '') !== (y ?? '');
  }).map(([, r]) => r);
}

/**
 * Confere as linhas da planilha com os lançamentos já importados daquela aba.
 * Iguais → nada muda. Diferentes → pareia pela mesma data e descrição, depois descrição e valor, depois data e valor.
 */
function conferir(existentes: Lancamento[], registros: Lancamento[], aba: string) {
  const linhasMudaram = new Map<string, number>();
  const chave = (l: Lancamento) => `${chaveLanc(l)}|${(l.quantidade ?? 0).toFixed(3)}`;
  const livres = [...existentes];
  const sobra: Lancamento[] = [];
  // 1) iguais (dá preferência ao da mesma linha)
  for (const r of registros) {
    const k = chave(r);
    let j = livres.findIndex((e) => chave(e) === k && e.origem?.linha === r.origem?.linha);
    if (j < 0) j = livres.findIndex((e) => chave(e) === k);
    if (j < 0) sobra.push(r);
    else {
      const e = livres.splice(j, 1)[0];
      if (r.origem && e.origem?.linha !== r.origem.linha) linhasMudaram.set(e.id, r.origem.linha);
    }
  }
  // 2) diferentes: pareia o que sobrou
  const d = (l: Lancamento) => norm(l.descricao).trim();
  const criterios: ((a: Lancamento, b: Lancamento) => boolean)[] = [
    (a, b) => a.data === b.data && d(a) === d(b) && a.tipo === b.tipo,
    (a, b) => d(a) === d(b) && Math.abs(a.valor - b.valor) < 0.005,
    (a, b) => a.data === b.data && Math.abs(a.valor - b.valor) < 0.005,
  ];
  const alterados: Alteracao[] = [];
  let resto = sobra;
  for (const c of criterios) {
    const fica: Lancamento[] = [];
    for (const r of resto) {
      const j = livres.findIndex((e) => c(r, e));
      if (j < 0) fica.push(r);
      else {
        const e = livres.splice(j, 1)[0];
        alterados.push({ atual: e, novo: r, campos: camposDiferentes(e, r) });
      }
    }
    resto = fica;
  }
  const porLinha = (x?: Lancamento) => x?.origem?.linha ?? 0;
  alterados.sort((x, y) => porLinha(x.novo) - porLinha(y.novo));
  resto.sort((x, y) => porLinha(x) - porLinha(y));
  livres.sort((x, y) => porLinha(x) - porLinha(y));
  return { revisao: { aba, alterados, incluidos: resto, removidos: livres } as RevisaoAba, linhasMudaram };
}

/**
 * Importa só o que entrou na planilha depois do último lançamento já computado e,
 * a cada importação, confere se as linhas já computadas foram alteradas por quem lança.
 *  - Marcador de cada aba: última linha lida (número e conteúdo). Acha a linha mesmo se inseriram linhas acima.
 *  - Linhas abaixo do marcador: entram direto.
 *  - Linhas até o marcador: comparadas com o que está no aplicativo → alterações, inclusões no meio e exclusões vão para revisão.
 *  - Primeira importação da aba: entra tudo, sem duplicar o que já foi lançado à mão.
 */
export function importarFinanceiroIncremental(obra: Obra, linhas: Linha[], hoje: string): ResultadoIncremental {
  const avisos: string[] = [];
  const marcasAntes = obra.importacoesFinanceiras ?? {};
  const marcas: Record<string, MarcaImportacao> = { ...marcasAntes };
  const revisao: RevisaoAba[] = [];
  const linhasMudaram = new Map<string, number>();
  const porAba = new Map<string, Linha[]>();
  for (const l of linhas) {
    const aba = String((l as Record<string, unknown>).__aba ?? '');
    if (!porAba.has(aba)) porAba.set(aba, []);
    porAba.get(aba)!.push(l);
  }
  const novos: Lancamento[] = [];
  const dataBr = (x?: string) => (x ? x.split('-').reverse().join('/') : 'sem data');
  for (const [aba, ls] of porAba) {
    const chave = norm(aba).trim();
    const m = marcasAntes[chave];
    const jaDaAba = obra.lancamentos.filter((x) => x.origem && norm(x.origem.aba).trim() === chave);
    let corte = -1;
    let semMarca = false;
    if (jaDaAba.length) {
      if (m) {
        corte = ls.findIndex((l) => linhaExcel(l, 0) === m.linha && assinaturaLinha(l) === m.assinatura);
        if (corte < 0) {
          for (let i = ls.length - 1; i >= 0; i--)
            if (assinaturaLinha(ls[i]) === m.assinatura) {
              corte = i;
              break;
            }
          if (corte >= 0) avisos.push(`${aba}: o último lançamento computado mudou de linha (${m.linha} → ${linhaExcel(ls[corte], corte)}): linhas foram inseridas ou apagadas acima dele.`);
          else avisos.push(`${aba}: a linha ${m.linha} do último lançamento computado (${dataBr(m.data)}) foi alterada ou apagada — conferi a aba inteira.`);
        }
      }
      // sem marcador válido: tudo o que está até a última linha já importada conta como "já computado"
      // sem marcador válido: "já computado" vai até a última linha que continua igual a um lançamento do aplicativo
      if (corte < 0) {
        semMarca = true;
        const chaves = new Set(jaDaAba.map(chaveLanc));
        for (let i = ls.length - 1; i >= 0; i--) {
          const reg = importarFinanceiro(obra, [ls[i]]).registros[0];
          if (reg && chaves.has(chaveLanc(reg))) {
            corte = i;
            break;
          }
        }
      }
    }
    // sem marcador: confere a aba inteira (a última linha computada pode ter sido a alterada)
    const antigas = semMarca ? ls : ls.slice(0, corte + 1);
    const depois = semMarca ? [] : ls.slice(corte + 1);
    const r = importarFinanceiro(obra, depois);
    avisos.push(...r.avisos.map((a) => `${aba}: ${a}`));
    if (jaDaAba.length) {
      novos.push(...r.registros);
      const conf = conferir(jaDaAba, importarFinanceiro(obra, antigas).registros, aba);
      conf.linhasMudaram.forEach((v, k) => linhasMudaram.set(k, v));
      const rv = conf.revisao;
      if (semMarca) {
        // o que vem depois da última linha ainda igual ao aplicativo é lançamento novo: entra direto
        const lim = corte >= 0 ? linhaExcel(ls[corte], corte) : 0;
        const noFim = rv.incluidos.filter((x) => (x.origem?.linha ?? 0) > lim);
        rv.incluidos = rv.incluidos.filter((x) => (x.origem?.linha ?? 0) <= lim);
        r.registros.push(...noFim);
        novos.push(...noFim);
      }
      const nRev = rv.alterados.length + rv.incluidos.length + rv.removidos.length;
      if (nRev) revisao.push(rv);
      avisos.unshift(
        `${aba}: conferidas ${semMarca ? jaDaAba.length : antigas.length} linha(s) já computadas${corte >= 0 ? ` (até a linha ${linhaExcel(ls[corte], corte)})` : ''} — ${
          nRev
            ? `${rv.alterados.length} alterada(s), ${rv.incluidos.length} incluída(s) no meio, ${rv.removidos.length} que sumiram da planilha: veja a revisão`
            : 'nenhuma alteração'
        }; ${r.registros.length} lançamento(s) novo(s) depois delas.`,
      );
    } else {
      const { novos: n, repetidos } = semRepetir(obra.lancamentos, r.registros);
      novos.push(...n);
      avisos.unshift(`${aba}: primeira importação — ${n.length} lançamento(s)${repetidos ? `; ${repetidos} já estavam no aplicativo e foram ignorados` : ''}.`);
    }
    const ult = ls[ls.length - 1];
    if (ult) {
      const datas = [...jaDaAba, ...r.registros].map((x) => x.data).filter(Boolean).sort();
      marcas[chave] = { aba, linha: linhaExcel(ult, ls.length - 1), assinatura: assinaturaLinha(ult), data: datas[datas.length - 1], em: hoje };
    }
  }
  return { novos, avisos, marcas, revisao, linhasMudaram };
}

/** Aplica as alterações aprovadas na revisão. Mantém a etapa e a parcela escolhidas no aplicativo, salvo se a planilha trouxer etapa. */
export function aplicarRevisao(lancamentos: Lancamento[], alterados: Alteracao[], incluidos: Lancamento[], removidos: Lancamento[]): Lancamento[] {
  const alt = new Map(alterados.map((a) => [a.atual.id, a.novo]));
  const fora = new Set(removidos.map((r) => r.id));
  return [
    ...lancamentos
      .filter((l) => !fora.has(l.id))
      .map((l) => {
        const n = alt.get(l.id);
        if (!n) return l;
        const { id: _id, itemId, ...resto } = n;
        return { ...l, ...resto, quantidade: n.quantidade, unidade: n.unidade, itemId: itemId ?? l.itemId };
      }),
    ...incluidos,
  ];
}
