/**
 * Acesso às capacidades da página publicada (armazenamento compartilhado e downloads).
 * Fora do claude.ai (aplicativo instalado com `npm run dev`) elas não existem e
 * o aplicativo usa o navegador.
 */

type ClaudeGlobal = { use(nome: string): Promise<unknown> };

function claudeGlobal(): ClaudeGlobal | null {
  const c = (window as unknown as { claude?: ClaudeGlobal }).claude;
  return c && typeof c.use === 'function' ? c : null;
}

/** Resolve a capacidade ou `null` (indisponível). Nunca rejeita. */
export async function capacidade<T>(nome: string, esperaMs = 10000): Promise<T | null> {
  const c = claudeGlobal();
  if (!c) return null;
  try {
    const r = await Promise.race([c.use(nome), new Promise((res) => setTimeout(() => res(null), esperaMs))]);
    return (r as T) ?? null;
  } catch {
    return null;
  }
}

/** A página está rodando dentro do claude.ai (link publicado)? */
export const emPaginaPublicada = () => claudeGlobal() !== null;

type Downloads = { save(req: { filename: string; data: string | Blob | ArrayBuffer | ArrayBufferView }): Promise<{ status: string }> };

/**
 * Oferece um arquivo para o usuário salvar. Na página publicada usa a capacidade
 * de downloads (o navegador pede confirmação); no aplicativo instalado, um link comum.
 * Devolve uma mensagem de erro, ou null se deu certo.
 */
export async function salvarArquivo(nome: string, dados: Blob | ArrayBuffer | string): Promise<string | null> {
  if (emPaginaPublicada()) {
    const d = await capacidade<Downloads>('downloads', 5000);
    if (!d) return 'Download indisponível nesta visualização. Abra o link no navegador do computador.';
    try {
      await d.save({ filename: nome, data: dados });
      return null;
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'declined') return null;
      if (code === 'host_unavailable') return 'Este aplicativo (celular) não salva arquivos. Abra o link no navegador do computador.';
      return `Não foi possível baixar o arquivo (${code ?? 'erro'}).`;
    }
  }
  const blob = dados instanceof Blob ? dados : new Blob([dados]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return null;
}
