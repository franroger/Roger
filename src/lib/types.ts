export type TipoExecucao = 'propria' | 'terceirizada' | 'mista';

export type StatusObra = 'planejamento' | 'em_andamento' | 'paralisada' | 'concluida';

export type CategoriaDespesa =
  | 'mao_obra_propria'
  | 'terceirizado'
  | 'material'
  | 'equipamento'
  | 'administrativo'
  | 'impostos'
  | 'outros';

/** Item / etapa da planilha orçamentária, já com o planejamento (cronograma). */
export interface ItemOrcamento {
  id: string;
  codigo: string;
  descricao: string;
  unidade: string;
  quantidade: number;
  /** Preço unitário de venda (o que está no contrato com o cliente). */
  precoUnitario: number;
  /** Custo unitário previsto (o que a empresa espera gastar). */
  custoUnitario: number;
  execucao: TipoExecucao;
  /** Equipe própria responsável ou empresa terceirizada. */
  responsavel: string;
  inicioPrevisto: string; // yyyy-mm-dd
  fimPrevisto: string; // yyyy-mm-dd
  /** Locais onde a etapa é executada (a quantidade é dividida pela área de cada um). */
  locais?: string[];
  /** Fases da etapa com o peso de cada uma no avanço (os pesos somam 100). */
  fases?: Fase[];
  /** Grupo do serviço: administração/preliminares ou execução. Sem valor, o aplicativo deduz pelo código e pelo nome. */
  grupo?: 'administracao' | 'execucao';
  /** Avanço acompanha o cronograma sozinho (ex.: taxa de administração e aluguel mensais). */
  avancoAutomatico?: boolean;
}

export interface Fase {
  nome: string;
  peso: number;
}

/** Registro de andamento: percentual físico acumulado de uma etapa numa data. */
export interface Medicao {
  id: string;
  data: string;
  itemId: string;
  percentual: number; // 0..100 acumulado
  observacao?: string;
}

export interface Lancamento {
  id: string;
  data: string;
  tipo: 'despesa' | 'receita';
  /** Etapa da planilha à qual a despesa/receita é apropriada (opcional). */
  itemId?: string;
  categoria: CategoriaDespesa | 'medicao' | 'adiantamento' | 'outros';
  descricao: string;
  valor: number;
  /** Receita: parcela do cronograma de recebimentos que este recebimento quita. */
  parcelaId?: string;
  /** Despesa de insumo: quantidade comprada e unidade (para o índice de consumo real). */
  quantidade?: number;
  unidade?: string;
  /** Lançamento importado: aba e linha da planilha de origem. */
  origem?: { aba: string; linha: number };
}

/** Até onde cada aba da planilha financeira já foi computada (para importar só o que é novo). */
export interface MarcaImportacao {
  aba: string;
  /** Linha do Excel do último lançamento já computado. */
  linha: number;
  /** Conteúdo dessa linha, para reconhecê-la mesmo que linhas sejam inseridas acima. */
  assinatura: string;
  /** Data do último lançamento computado nessa aba. */
  data?: string;
  /** Quando foi a importação. */
  em: string;
}

export interface Obra {
  id: string;
  nome: string;
  cliente: string;
  endereco: string;
  numeroContrato: string;
  valorContrato: number;
  dataInicio: string;
  dataFim: string;
  status: StatusObra;
  observacoes: string;
  itens: ItemOrcamento[];
  medicoes: Medicao[];
  lancamentos: Lancamento[];
  criadoEm: string;
  /** Data em que a obra atingiu 100% (opcional). */
  ultimaConclusao?: string;
  /** Preenchido quando a obra é um cenário (simulação) de outra obra; fica fora dos totais da carteira. */
  cenarioDe?: string;
  /** Dados e condições do contrato com o cliente. */
  contrato?: DadosContrato;
  /** Fachadas e áreas da obra, divididas em panos (prumada × pavimento). */
  locais?: Local[];
  /** Produção registrada no diário de obra. */
  apontamentos?: Apontamento[];
  /** Condições de cada dia (clima, efetivo, paralisações) vindas do RDO. */
  diasRdo?: RegistroDia[];
  /** Despesas sem etapa: rateio automático pela produção medida (padrão) ou só apropriação manual. */
  apropriacao?: 'automatica' | 'manual';
  /** Regras de insumo: o material só é rateado entre as etapas que o consomem. */
  regrasInsumo?: RegraInsumo[];
  /** Marcador da última linha importada, por aba da planilha financeira (chave = nome da aba normalizado). */
  importacoesFinanceiras?: Record<string, MarcaImportacao>;
}

/** Insumo (palavras da descrição da despesa) → etapas que o consomem. */
export interface RegraInsumo {
  id: string;
  /** Nome do insumo (ex.: "Cimento") e unidade de consumo (kg, m³, L...). */
  nome?: string;
  unidade?: string;
  /** Consumo do insumo por unidade de cada etapa (itemId → coeficiente), como numa composição de custo.
   *  Com coeficientes, o rateio é pelo consumo (quantidade executada × coeficiente); sem eles, pelo valor produzido. */
  coeficientes?: Record<string, number>;
  /** Palavras separadas por vírgula, ex.: "cimento, areia, cal". Termine com * para aceitar o começo da palavra (ex.: "vergalh*"). */
  insumo: string;
  etapas: string[];
}

export type CondicaoDia = 'praticavel' | 'parcial' | 'impraticavel';

/** Um dia do Relatório Diário de Obra. */
export interface RegistroDia {
  id: string;
  data: string;
  responsavel: string;
  climaManha: string;
  climaTarde: string;
  condicao: CondicaoDia;
  efetivoProprio: number;
  efetivoTerceirizado: number;
  horasParadas: number;
  motivoParalisacao: string;
  ocorrencias: string;
  /** Link do relatório original (ex.: página do RDO no Mais Controle). */
  link?: string;
}

export const ROTULO_CONDICAO: Record<CondicaoDia, string> = {
  praticavel: 'Praticável',
  parcial: 'Parcialmente praticável',
  impraticavel: 'Impraticável',
};

/**
 * Local de execução: uma fachada, a cobertura, um reservatório...
 * A fachada é dividida em panos: prumadas (descidas do balancim) × pavimentos.
 */
export interface Local {
  id: string;
  nome: string;
  /** Fachada (dividida em panos) ou área/ambiente (laje, guarita, banheiro...). */
  tipo?: 'fachada' | 'area';
  /** Área ou extensão total do local, na unidade das etapas (m², m). */
  area: number;
  pavimentos: number;
  prumadas: number;
  /** Largura de cada prumada/balancim (m), na ordem da numeração. Sem isso, todas iguais. */
  larguras?: number[];
  /** Altura de cada pavimento (m), do 1º ao último. Sem isso, todos iguais. */
  alturas?: number[];
  /** Altura da platibanda acima do último pavimento (m). Vira uma linha a mais no topo do mapa. */
  platibanda?: number;
  /** Panos que não existem nesta fachada ("coluna-nível"), ex.: coluna com 5 pavimentos numa grade de 6. */
  inexistentes?: string[];
}

/** Registro de produção do diário de obra. */
export interface Apontamento {
  id: string;
  /** Data do registro (ou fim do período). É a data em que o avanço passa a contar. */
  data: string;
  /** Início do período, quando o registro cobre de uma data a outra. */
  dataInicio?: string;
  itemId: string;
  localId?: string;
  /** Quantidade executada, na unidade da etapa. */
  quantidade: number;
  /** Panos concluídos, no formato "prumada-pavimento" (ex.: "3-12"). */
  panos?: string[];
  /** Fase da etapa (ex.: "Manta"). Sem fase = vale para a etapa inteira. */
  fase?: string;
  /** Panos: "execucao" = em execução (conta 50%); sem valor = pronto. */
  situacao?: 'execucao';
  /** Alternativa à quantidade: % acumulado concluído no local (ou na etapa, sem local). */
  percentual?: number;
  equipe?: string;
  observacao?: string;
}

export type Periodicidade = 'mensal' | 'quinzenal' | 'por_etapa' | 'parcelas_fixas' | 'outra';

/** Parcela prevista de recebimento do cliente. */
export interface Parcela {
  id: string;
  descricao: string;
  dataPrevista: string;
  valor: number;
}

export interface DadosContrato {
  dataAssinatura: string;
  prazoDias: number;
  tipoPrazo: 'corridos' | 'uteis';
  adiantamentoPct: number;
  periodicidade: Periodicidade;
  /** Dias para o cliente pagar após a medição/nota. */
  prazoPagamentoDias: number;
  retencaoPct: number;
  multaAtrasoPctDia: number;
  multaLimitePct: number;
  /** Parte fixa da multa por atraso (% do contrato), aplicada quando há atraso. */
  multaFixaPct?: number;
  /** Pagamento em parcelas fixas: sinal + N parcelas iguais num dia do mês. */
  sinalValor?: number;
  parcelasQtd?: number;
  parcelaValor?: number;
  diaPagamento?: number;
  reajuste: string;
  garantia: string;
  condicoesPagamento: string;
  clausulas: string;
  parcelas: Parcela[];
  textoContrato?: string;
  nomeArquivo?: string;
}

export const ROTULO_PERIODICIDADE: Record<Periodicidade, string> = {
  mensal: 'Medição mensal',
  quinzenal: 'Medição quinzenal',
  por_etapa: 'Por etapa concluída',
  parcelas_fixas: 'Sinal + parcelas mensais fixas',
  outra: 'Outra (ver condições)',
};

export function contratoVazio(): DadosContrato {
  return {
    dataAssinatura: '',
    prazoDias: 0,
    tipoPrazo: 'corridos',
    adiantamentoPct: 0,
    periodicidade: 'mensal',
    prazoPagamentoDias: 30,
    retencaoPct: 0,
    multaAtrasoPctDia: 0,
    multaLimitePct: 10,
    reajuste: '',
    garantia: '',
    condicoesPagamento: '',
    clausulas: '',
    parcelas: [],
  };
}

export interface BancoDados {
  versao: 1;
  obras: Obra[];
}

export const ROTULO_EXECUCAO: Record<TipoExecucao, string> = {
  propria: 'Equipe própria',
  terceirizada: 'Terceirizado',
  mista: 'Própria + terceirizado',
};

export const ROTULO_STATUS: Record<StatusObra, string> = {
  planejamento: 'Planejamento',
  em_andamento: 'Em andamento',
  paralisada: 'Paralisada',
  concluida: 'Concluída',
};

export const ROTULO_CATEGORIA: Record<string, string> = {
  mao_obra_propria: 'Mão de obra própria',
  terceirizado: 'Serviço terceirizado',
  material: 'Material',
  equipamento: 'Equipamento / andaime',
  administrativo: 'Administrativo',
  impostos: 'Impostos / taxas',
  outros: 'Outros',
  medicao: 'Recebimento de medição',
  adiantamento: 'Adiantamento',
};

export const CATEGORIAS_DESPESA: CategoriaDespesa[] = [
  'mao_obra_propria',
  'terceirizado',
  'material',
  'equipamento',
  'administrativo',
  'impostos',
  'outros',
];

export const CATEGORIAS_RECEITA = ['medicao', 'adiantamento', 'outros'] as const;
