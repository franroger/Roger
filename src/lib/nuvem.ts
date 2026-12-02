/**
 * Armazenamento compartilhado das obras (capacidade `db` da página publicada).
 *
 * Estrutura:
 *   obras/<id>                       → dados principais da obra + controle (_rev, _partes)
 *   obras/<id>/partes/<campo>-<n>    → pedaços das listas grandes (≤ ~180 KB cada)
 *
 * Listas grandes (andamento, lançamentos, diário, dias do RDO) e o texto do contrato
 * ficam em partes, para nenhum documento passar do limite de 256 KB.
 */
import type { Obra } from './types';

type Snap = { id: string; exists: boolean; data(): Record<string, unknown> | undefined; metadata: { fromCache: boolean } };
type QSnap = { docs: Snap[]; docChanges(): { type: 'added' | 'modified' | 'removed'; doc: Snap }[]; metadata: { fromCache: boolean } };
type DocRef = { get(): Promise<Snap>; set(d: Record<string, unknown>): Promise<void>; delete(): Promise<void> };
export type DB = {
  doc(path: string): DocRef;
  collection(path: string): { onSnapshot(next: (s: QSnap) => void, err?: (e: { code: string; message: string }) => void): () => void };
};

const CAMPOS = ['medicoes', 'lancamentos', 'apontamentos', 'diasRdo'] as const;
const LIMITE = 180_000;
const bytes = (s: string) => new TextEncoder().encode(s).length;

type Partes = Record<string, Record<string, unknown>>; // nome do doc → corpo

/** Divide a obra em documento principal + partes. */
function dividir(obra: Obra): { principal: Record<string, unknown>; partes: Partes; contagem: Record<string, number> } {
  const partes: Partes = {};
  const contagem: Record<string, number> = {};
  for (const campo of CAMPOS) {
    const lista = (obra[campo] as unknown[] | undefined) ?? [];
    let pedaco: unknown[] = [];
    let tam = 2;
    let n = 0;
    const fechar = () => {
      partes[`${campo}-${n}`] = { itens: pedaco };
      n++;
      pedaco = [];
      tam = 2;
    };
    for (const item of lista) {
      const t = bytes(JSON.stringify(item)) + 1;
      if (pedaco.length && tam + t > LIMITE) fechar();
      pedaco.push(item);
      tam += t;
    }
    if (pedaco.length) fechar();
    contagem[campo] = n;
  }
  const texto = obra.contrato?.textoContrato ?? '';
  let nTexto = 0;
  for (let i = 0; i < texto.length; i += 60_000) partes[`texto-${nTexto++}`] = { texto: texto.slice(i, i + 60_000) };
  contagem.texto = nTexto;

  const principal: Record<string, unknown> = { ...obra };
  for (const campo of CAMPOS) delete principal[campo];
  if (obra.contrato) principal.contrato = { ...obra.contrato, textoContrato: undefined };
  return { principal: JSON.parse(JSON.stringify(principal)), partes, contagem };
}

export type EstadoNuvem = 'carregando' | 'sincronizado' | 'salvando' | 'erro' | 'sem-permissao' | 'local';

export class Nuvem {
  private ultimoSalvo = new Map<string, string>(); // caminho → JSON gravado
  private revConhecida = new Map<string, number>(); // obra → _rev já carregada
  private contagens = new Map<string, Record<string, number>>();
  private fila: Promise<void> = Promise.resolve();

  constructor(private db: DB) {}

  /** Ouve a coleção de obras; chama `aoMudar` com obras novas/alteradas e ids removidos. */
  ouvir(aoMudar: (alteradas: Obra[], removidas: string[], definitivo: boolean) => void, aoErro: (codigo: string) => void): () => void {
    return this.db.collection('obras').onSnapshot(
      async (snap) => {
        const alteradas: Obra[] = [];
        const removidas: string[] = [];
        for (const ch of snap.docChanges()) {
          const id = ch.doc.id;
          if (ch.type === 'removed') {
            removidas.push(id);
            this.revConhecida.delete(id);
            continue;
          }
          const corpo = ch.doc.data() as Record<string, unknown>;
          const rev = Number(corpo._rev ?? 0);
          if (this.revConhecida.get(id) === rev) continue; // já temos (inclusive nossa própria gravação)
          try {
            alteradas.push(await this.montar(id, corpo));
            this.revConhecida.set(id, rev);
          } catch {
            /* parte ainda não disponível: a próxima entrega traz */
          }
        }
        aoMudar(alteradas, removidas, !snap.metadata.fromCache);
      },
      (e) => aoErro(e.code),
    );
  }

  private async montar(id: string, corpo: Record<string, unknown>): Promise<Obra> {
    const contagem = (corpo._partes as Record<string, number>) ?? {};
    const obra = { ...corpo } as Record<string, unknown>;
    delete obra._rev;
    delete obra._partes;
    for (const campo of CAMPOS) {
      const lista: unknown[] = [];
      for (let k = 0; k < (contagem[campo] ?? 0); k++) {
        const s = await this.db.doc(`obras/${id}/partes/${campo}-${k}`).get();
        const itens = (s.data()?.itens as unknown[]) ?? [];
        this.ultimoSalvo.set(`obras/${id}/partes/${campo}-${k}`, JSON.stringify({ itens }));
        lista.push(...itens);
      }
      obra[campo] = lista;
    }
    let texto = '';
    for (let k = 0; k < (contagem.texto ?? 0); k++) {
      const s = await this.db.doc(`obras/${id}/partes/texto-${k}`).get();
      const t = (s.data()?.texto as string) ?? '';
      this.ultimoSalvo.set(`obras/${id}/partes/texto-${k}`, JSON.stringify({ texto: t }));
      texto += t;
    }
    if (obra.contrato && texto) (obra.contrato as Record<string, unknown>).textoContrato = texto;
    this.contagens.set(id, contagem);
    return obra as unknown as Obra;
  }

  /** Grava a obra (só as partes que mudaram). As gravações entram numa fila, uma de cada vez. */
  salvar(obra: Obra): Promise<void> {
    this.fila = this.fila.catch(() => undefined).then(() => this.salvarAgora(obra));
    return this.fila;
  }

  private async salvarAgora(obra: Obra) {
    const { principal, partes, contagem } = dividir(obra);
    const antes = this.contagens.get(obra.id) ?? {};
    for (const [nome, corpo] of Object.entries(partes)) {
      const caminho = `obras/${obra.id}/partes/${nome}`;
      const json = JSON.stringify(corpo);
      if (this.ultimoSalvo.get(caminho) === json) continue;
      await this.db.doc(caminho).set(corpo);
      this.ultimoSalvo.set(caminho, json);
    }
    // apaga pedaços que sobraram de uma versão maior
    for (const [campo, n] of Object.entries(antes)) {
      for (let k = contagem[campo] ?? 0; k < n; k++) {
        const caminho = `obras/${obra.id}/partes/${campo}-${k}`;
        await this.db.doc(caminho).delete();
        this.ultimoSalvo.delete(caminho);
      }
    }
    const rev = Date.now();
    this.revConhecida.set(obra.id, rev);
    this.contagens.set(obra.id, contagem);
    await this.db.doc(`obras/${obra.id}`).set({ ...principal, _rev: rev, _partes: contagem });
  }

  excluir(id: string): Promise<void> {
    this.fila = this.fila.catch(() => undefined).then(async () => {
      await this.db.doc(`obras/${id}`).delete();
      const c = this.contagens.get(id) ?? {};
      for (const [campo, n] of Object.entries(c)) for (let k = 0; k < n; k++) await this.db.doc(`obras/${id}/partes/${campo}-${k}`).delete();
      this.contagens.delete(id);
      this.revConhecida.delete(id);
    });
    return this.fila;
  }
}
