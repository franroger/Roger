import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BancoDados, Obra } from './types';
import { hojeISO, uid } from './format';
import { capacidade, emPaginaPublicada } from './plataforma';
import { Nuvem, type DB, type EstadoNuvem } from './nuvem';

const CHAVE = 'gestao-obras:v1';
const ESPERA_GRAVAR = 1500; // ms sem alterações antes de gravar

function carregarLocal(): BancoDados {
  try {
    const raw = localStorage.getItem(CHAVE);
    if (raw) {
      const db = JSON.parse(raw) as BancoDados;
      if (Array.isArray(db.obras)) return db;
    }
  } catch {
    /* armazenamento indisponível */
  }
  return { versao: 1, obras: [] };
}

export function novaObraVazia(): Obra {
  const hoje = hojeISO();
  return {
    id: uid(),
    nome: '',
    cliente: '',
    endereco: '',
    numeroContrato: '',
    valorContrato: 0,
    dataInicio: hoje,
    dataFim: hoje,
    status: 'planejamento',
    observacoes: '',
    itens: [],
    medicoes: [],
    lancamentos: [],
    criadoEm: hoje,
  };
}

interface Ctx {
  obras: Obra[];
  obter: (id: string) => Obra | undefined;
  salvarObra: (obra: Obra) => void;
  atualizarObra: (id: string, fn: (o: Obra) => Obra) => void;
  excluirObra: (id: string) => void;
  substituirTudo: (db: BancoDados) => void;
  exportar: () => string;
  /** Situação do armazenamento: na nuvem (link publicado) ou só no navegador. */
  estado: EstadoNuvem;
  mensagemEstado: string;
}

const StoreCtx = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const publicado = emPaginaPublicada();
  const [obras, setObras] = useState<Obra[]>(() => (publicado ? [] : carregarLocal().obras));
  const [estado, setEstado] = useState<EstadoNuvem>(publicado ? 'carregando' : 'local');
  const [mensagem, setMensagem] = useState('');

  const nuvem = useRef<Nuvem | null>(null);
  const sujas = useRef(new Set<string>()); // obras alteradas aqui, ainda não gravadas
  const excluidas = useRef(new Set<string>());
  const obrasRef = useRef(obras);
  obrasRef.current = obras;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---------- conexão com o armazenamento compartilhado ----------
  useEffect(() => {
    if (!publicado) return;
    let parar: (() => void) | null = null;
    let vivo = true;
    const limite = setTimeout(() => {
      if (vivo) {
        setEstado((e) => (e === 'carregando' ? 'erro' : e));
        setMensagem('O armazenamento não respondeu ainda. Verifique a conexão; os dados aparecem quando ele responder.');
      }
    }, 10000);
    capacidade<DB>('db').then((db) => {
      if (!vivo) return;
      if (!db) {
        clearTimeout(limite);
        setEstado('local');
        setMensagem('Armazenamento compartilhado indisponível nesta visualização (é preciso estar conectado ao claude.ai). Os dados ficam só neste navegador.');
        setObras(carregarLocal().obras);
        return;
      }
      const n = new Nuvem(db);
      nuvem.current = n;
      parar = n.ouvir(
        (alteradas, removidas, definitivo) => {
          if (definitivo) {
            clearTimeout(limite);
            setEstado((e) => (e === 'carregando' || e === 'erro' ? 'sincronizado' : e));
            setMensagem('');
          }
          if (!alteradas.length && !removidas.length) return;
          setObras((atual) => {
            let lista = atual.filter((o) => !removidas.includes(o.id));
            for (const o of alteradas) {
              if (sujas.current.has(o.id) || excluidas.current.has(o.id)) continue; // a versão local, ainda não gravada, prevalece
              lista = lista.some((x) => x.id === o.id) ? lista.map((x) => (x.id === o.id ? o : x)) : [...lista, o];
            }
            return lista;
          });
        },
        (codigo) => {
          clearTimeout(limite);
          setEstado('erro');
          setMensagem(codigo === 'revoked' ? 'O acesso a esta página mudou. Recarregue a página.' : `Falha na conexão com o armazenamento (${codigo}). Recarregue a página.`);
        },
      );
    });
    return () => {
      vivo = false;
      clearTimeout(limite);
      parar?.();
    };
  }, [publicado]);

  // ---------- gravação ----------
  const gravarPendentes = useCallback(async () => {
    const n = nuvem.current;
    if (!n) return;
    setEstado('salvando');
    try {
      for (const id of [...excluidas.current]) {
        await n.excluir(id);
        excluidas.current.delete(id);
      }
      for (const id of [...sujas.current]) {
        const o = obrasRef.current.find((x) => x.id === id);
        sujas.current.delete(id);
        if (!o) continue;
        try {
          await n.salvar(o);
        } catch (e) {
          sujas.current.add(id); // tenta de novo na próxima gravação
          throw e;
        }
      }
      setEstado(sujas.current.size || excluidas.current.size ? 'salvando' : 'sincronizado');
      setMensagem('');
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'erro';
      if (code === 'invalid_argument') {
        setEstado('sem-permissao');
        setMensagem('Você não tem permissão para alterar as obras deste link (acesso só de leitura). Peça ao dono para dar acesso de colaborador.');
      } else if (code === 'quota_exceeded') {
        setEstado('erro');
        setMensagem('O armazenamento está cheio. Exporte um backup e apague obras antigas ou cenários.');
      } else {
        setEstado('erro');
        setMensagem(`Não foi possível salvar agora (${code}). As alterações continuam nesta tela; tente de novo em instantes.`);
      }
    }
  }, []);

  const agendar = useCallback(() => {
    if (!nuvem.current) return;
    setEstado('salvando');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void gravarPendentes();
    }, ESPERA_GRAVAR);
  }, [gravarPendentes]);

  // modo local: grava no navegador
  useEffect(() => {
    if (estado !== 'local') return;
    try {
      localStorage.setItem(CHAVE, JSON.stringify({ versao: 1, obras }));
    } catch {
      /* ignore */
    }
  }, [obras, estado]);

  // avisa antes de fechar com alterações não gravadas
  useEffect(() => {
    const aviso = (e: BeforeUnloadEvent) => {
      if (sujas.current.size || excluidas.current.size) e.preventDefault();
    };
    window.addEventListener('beforeunload', aviso);
    return () => window.removeEventListener('beforeunload', aviso);
  }, []);

  const marcar = useCallback(
    (id: string) => {
      sujas.current.add(id);
      agendar();
    },
    [agendar],
  );

  const salvarObra = useCallback(
    (obra: Obra) => {
      setObras((l) => (l.some((o) => o.id === obra.id) ? l.map((o) => (o.id === obra.id ? obra : o)) : [...l, obra]));
      marcar(obra.id);
    },
    [marcar],
  );

  const atualizarObra = useCallback(
    (id: string, fn: (o: Obra) => Obra) => {
      setObras((l) => l.map((o) => (o.id === id ? fn(o) : o)));
      marcar(id);
    },
    [marcar],
  );

  const excluirObra = useCallback(
    (id: string) => {
      setObras((l) => l.filter((o) => o.id !== id));
      sujas.current.delete(id);
      excluidas.current.add(id);
      agendar();
    },
    [agendar],
  );

  const substituirTudo = useCallback(
    (novo: BancoDados) => {
      const novos = new Set(novo.obras.map((o) => o.id));
      for (const o of obrasRef.current) if (!novos.has(o.id)) excluidas.current.add(o.id);
      setObras(novo.obras);
      for (const o of novo.obras) sujas.current.add(o.id);
      agendar();
    },
    [agendar],
  );

  const valor = useMemo<Ctx>(
    () => ({
      obras,
      obter: (id) => obras.find((o) => o.id === id),
      salvarObra,
      atualizarObra,
      excluirObra,
      substituirTudo,
      exportar: () => JSON.stringify({ versao: 1, obras }, null, 2),
      estado,
      mensagemEstado: mensagem,
    }),
    [obras, salvarObra, atualizarObra, excluirObra, substituirTudo, estado, mensagem],
  );

  return <StoreCtx.Provider value={valor}>{children}</StoreCtx.Provider>;
}

export function useStore(): Ctx {
  const c = useContext(StoreCtx);
  if (!c) throw new Error('StoreProvider ausente');
  return c;
}
