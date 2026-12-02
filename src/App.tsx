import { NavLink, Route, Routes } from 'react-router-dom';
import { useStore } from './lib/store';
import PainelGeral from './pages/PainelGeral';
import ObraDetalhe from './pages/ObraDetalhe';
import Dados from './pages/Dados';

const ROTULO_ESTADO = {
  carregando: 'Carregando…',
  sincronizado: 'Tudo salvo',
  salvando: 'Salvando…',
  erro: 'Não salvo',
  'sem-permissao': 'Somente leitura',
  local: 'Salvo neste navegador',
} as const;

export default function App() {
  const { estado, mensagemEstado } = useStore();
  return (
    <>
      <header className="topo">
        <span className="marca">Gestão de Obras</span>
        <nav>
          <NavLink to="/" end>
            Painel das obras
          </NavLink>
          <NavLink to="/dados">Backup e dados</NavLink>
        </nav>
        <span className={`estado-salvo ${estado}`} title={mensagemEstado || ROTULO_ESTADO[estado]} role="status">
          {ROTULO_ESTADO[estado]}
        </span>
      </header>
      <main>
        {mensagemEstado && <div className="aviso">{mensagemEstado}</div>}
        <Routes>
          <Route path="/" element={<PainelGeral />} />
          <Route path="/obra/:id" element={<ObraDetalhe />} />
          <Route path="/dados" element={<Dados />} />
          <Route path="*" element={<PainelGeral />} />
        </Routes>
      </main>
    </>
  );
}
