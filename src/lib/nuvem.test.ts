import { describe, expect, it } from 'vitest';
import { Nuvem, type DB } from './nuvem';
import { obraExemplo } from './demo';
import type { Obra } from './types';

/** Armazenamento em memória com a mesma interface usada pela Nuvem (doc/collection/onSnapshot). */
function memoria() {
  const docs = new Map<string, Record<string, unknown>>();
  const ouvintes: (() => void)[] = [];
  const snap = (path: string) => {
    const d = docs.get(path);
    return { id: path.split('/').pop()!, exists: !!d, data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined), metadata: { fromCache: false } };
  };
  const tamanhos: number[] = [];
  const db: DB = {
    doc: (path) => ({
      get: async () => snap(path),
      set: async (d) => {
        const t = new TextEncoder().encode(JSON.stringify(d)).length;
        tamanhos.push(t);
        if (t > 256 * 1024) throw { code: 'invalid_argument', message: 'grande demais' };
        docs.set(path, JSON.parse(JSON.stringify(d)));
        ouvintes.forEach((f) => f());
      },
      delete: async () => {
        docs.delete(path);
        ouvintes.forEach((f) => f());
      },
    }),
    collection: (path) => ({
      onSnapshot: (next) => {
        let antes = new Map<string, string>();
        const emitir = () => {
          const agora = new Map([...docs].filter(([k]) => k.split('/').length === 2 && k.startsWith(path + '/')).map(([k, v]) => [k, JSON.stringify(v)]));
          const ch: { type: 'added' | 'modified' | 'removed'; doc: ReturnType<typeof snap> }[] = [];
          for (const [k, v] of agora) if (!antes.has(k)) ch.push({ type: 'added', doc: snap(k) }); else if (antes.get(k) !== v) ch.push({ type: 'modified', doc: snap(k) });
          for (const k of antes.keys()) if (!agora.has(k)) ch.push({ type: 'removed', doc: { ...snap(k), exists: true } });
          antes = agora;
          if (ch.length) next({ docs: [...agora.keys()].map(snap), docChanges: () => ch, metadata: { fromCache: false } });
        };
        ouvintes.push(emitir);
        emitir();
        return () => undefined;
      },
    }),
  };
  return { db, docs, tamanhos };
}

const esperar = () => new Promise((r) => setTimeout(r, 20));

describe('armazenamento compartilhado', () => {
  it('grava obra grande em partes, outro computador remonta igual, partes que sobram são apagadas', async () => {
    const m = memoria();
    const obra = obraExemplo();
    // 4.000 registros de diário (~1 MB) + texto de contrato longo
    const ap = obra.apontamentos![0];
    obra.apontamentos = Array.from({ length: 4000 }, (_, k) => ({ ...ap, id: `a${k}`, observacao: 'x'.repeat(150) }));
    obra.contrato = { ...obra.contrato!, textoContrato: 'Cláusula '.repeat(20000) };

    await new Nuvem(m.db).salvar(obra);
    expect(Math.max(...m.tamanhos)).toBeLessThan(256 * 1024);
    const partes = [...m.docs.keys()].filter((k) => k.includes('/partes/apontamentos-'));
    expect(partes.length).toBeGreaterThan(3);

    // outro "computador"
    const recebidas: Obra[] = [];
    new Nuvem(m.db).ouvir((alt) => recebidas.push(...alt), () => undefined);
    await esperar();
    expect(recebidas).toHaveLength(1);
    expect(recebidas[0].apontamentos).toHaveLength(4000);
    expect(recebidas[0].contrato!.textoContrato).toBe(obra.contrato!.textoContrato);
    expect(recebidas[0].itens).toEqual(obra.itens);

    // encolhe: só 10 registros → pedaços extras apagados
    const n2 = new Nuvem(m.db);
    n2.ouvir(() => undefined, () => undefined);
    await esperar();
    await n2.salvar({ ...recebidas[0], apontamentos: recebidas[0].apontamentos!.slice(0, 10) });
    expect([...m.docs.keys()].filter((k) => k.includes('/partes/apontamentos-'))).toHaveLength(1);

    // exclusão remove tudo
    await n2.excluir(obra.id);
    expect([...m.docs.keys()].filter((k) => k.startsWith(`obras/${obra.id}`))).toHaveLength(0);
  });

  it('só regrava as partes que mudaram', async () => {
    const m = memoria();
    const n = new Nuvem(m.db);
    const obra = obraExemplo();
    await n.salvar(obra);
    const antes = m.tamanhos.length;
    await n.salvar({ ...obra, nome: 'Outro nome' });
    expect(m.tamanhos.length - antes).toBe(1); // só o documento principal
  });
});
