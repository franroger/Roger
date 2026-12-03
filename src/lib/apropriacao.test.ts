import { describe, expect, it } from 'vitest';
import { apropriarDespesas, casaPalavra, custoPorEtapa, despesasSemRegra, indicesInsumo, regrasSugeridas } from './apropriacao';
import { analisarObra } from './calc';
import type { ItemOrcamento, Lancamento, Obra } from './types';

const item = (id: string, codigo: string, valor: number, extra: Partial<ItemOrcamento> = {}): ItemOrcamento => ({
  id, codigo, descricao: `Serviço ${codigo}`, unidade: 'm²', quantidade: 1, precoUnitario: valor, custoUnitario: valor * 0.7,
  execucao: 'propria', responsavel: '', inicioPrevisto: '2026-01-01', fimPrevisto: '2026-12-31', ...extra,
});
const desp = (id: string, data: string, valor: number, categoria: Lancamento['categoria'], itemId?: string): Lancamento => ({
  id, data, tipo: 'despesa', categoria, descricao: id, valor, itemId,
});
const base = (): Obra => ({
  id: 'o', nome: 'Teste', cliente: '', endereco: '', numeroContrato: '', valorContrato: 0, dataInicio: '2026-01-01', dataFim: '2026-12-31',
  status: 'em_andamento', observacoes: '', criadoEm: '2026-01-01',
  itens: [item('adm', '1.1', 10000, { descricao: 'Taxa de administração local' }), item('a', '2.1', 30000), item('b', '2.2', 10000)],
  medicoes: [
    { id: 'm1', data: '2026-03-20', itemId: 'a', percentual: 10 }, // R$ 3.000 medidos em março
    { id: 'm2', data: '2026-03-25', itemId: 'b', percentual: 10 }, // R$ 1.000 medidos em março
  ],
  lancamentos: [],
});

describe('apropriação automática de despesas', () => {
  it('rateia material do mês pelo valor medido de cada etapa de execução', () => {
    const o = { ...base(), lancamentos: [desp('mat', '2026-03-10', 800, 'material')] };
    const { rateado, pendente } = custoPorEtapa(o, '2026-03-31');
    expect(rateado.get('a')).toBeCloseTo(600); // 3.000 / 4.000
    expect(rateado.get('b')).toBeCloseTo(200);
    expect(rateado.get('adm')).toBeUndefined(); // material não vai para administração
    expect(pendente).toBe(0);
  });

  it('despesa lançada direto na etapa não é rateada', () => {
    const o = { ...base(), lancamentos: [desp('d', '2026-03-10', 500, 'material', 'b')] };
    const ap = apropriarDespesas(o, '2026-03-31');
    expect(ap[0].criterio).toBe('direta');
    expect(custoPorEtapa(o, '2026-03-31').direto.get('b')).toBe(500);
  });

  it('aluguel/equipamento vai para administração; sem medição no mês usa o cronograma', () => {
    const o = { ...base(), lancamentos: [desp('and', '2026-03-05', 1000, 'equipamento')] };
    const ap = apropriarDespesas(o, '2026-03-31')[0];
    expect(ap.criterio).toBe('cronograma');
    expect(ap.partes.get('adm')).toBeCloseTo(1000);
  });

  it('mês sem produção usa o acumulado medido até o mês', () => {
    const o = { ...base(), lancamentos: [desp('mo', '2026-04-15', 400, 'mao_obra_propria')] };
    const ap = apropriarDespesas(o, '2026-04-30')[0];
    expect(ap.criterio).toBe('acumulado');
    expect(ap.partes.get('a')).toBeCloseTo(300);
  });

  it('entra no gasto por etapa da análise; modo manual deixa sem etapa', () => {
    const o = { ...base(), lancamentos: [desp('mat', '2026-03-10', 800, 'material')] };
    const a = analisarObra(o, '2026-03-31');
    expect(a.itens.find((x) => x.item.id === 'a')!.gasto).toBeCloseTo(600);
    expect(a.despesasRateadas).toBeCloseTo(800);
    expect(a.despesasSemEtapa).toBe(0);
    const m = analisarObra({ ...o, apropriacao: 'manual' }, '2026-03-31');
    expect(m.despesasSemEtapa).toBe(800);
    expect(m.despesasRateadas).toBe(0);
  });
});

describe('regras de insumo (composições)', () => {
  const obra = (): Obra => ({
    ...base(),
    itens: [
      item('alv', '3.1', 50, { descricao: 'Alvenaria de bloco cerâmico 14x19x39', quantidade: 400 }),
      item('cha', '3.2', 5, { descricao: 'Chapisco 1:3', quantidade: 1000 }),
      item('emb', '3.3', 30, { descricao: 'Emboço 1:2:8 e=2,5 cm', quantidade: 500 }),
      item('pin', '4.1', 10, { descricao: 'Pintura acrílica 2 demãos', quantidade: 1000 }),
    ],
    medicoes: ['alv', 'cha', 'emb', 'pin'].map((id, k) => ({ id: `m${k}`, data: '2026-05-20', itemId: id, percentual: 100 })),
  });

  it('cimento é rateado pelo consumo (m² executados × kg/m²) só entre quem leva cimento', () => {
    const o = obra();
    o.regrasInsumo = regrasSugeridas(o);
    o.lancamentos = [
      { ...desp('c', '2026-05-10', 2000, 'material'), descricao: 'Cimento CP-II 50 kg' },
      { ...desp('t', '2026-05-11', 600, 'material'), descricao: 'Tinta acrílica 18 L' },
    ];
    const [cim, tin] = apropriarDespesas(o, '2026-05-31');
    expect(cim.regra?.nome).toBe('Cimento');
    // alvenaria 400 × 2,2 = 880 kg · chapisco 1000 × 2,0 = 2000 kg · emboço 500 × 4,0 = 2000 kg → 4880 kg
    expect(cim.partes.get('alv')).toBeCloseTo((2000 * 880) / 4880);
    expect(cim.partes.get('cha')).toBeCloseTo((2000 * 2000) / 4880);
    expect(cim.partes.get('emb')).toBeCloseTo((2000 * 2000) / 4880);
    expect(cim.partes.get('pin')).toBeUndefined();
    expect(tin.partes.get('pin')).toBeCloseTo(600);
    expect(tin.partes.size).toBe(1);
  });

  it('composições da fachada: remoção de rejunte não consome rejunte; emboço leva cimento e areia', () => {
    const o: Obra = {
      ...base(),
      itens: [
        item('r1', '2.9', 12.7, { descricao: 'Remoção de rejuntamento em cerâmica - mín. 3 mm', quantidade: 3185 }),
        item('r2', '2.10', 21.18, { descricao: 'Repasse de rejunte em revestimento cerâmico', quantidade: 3185 }),
        item('as', '2.7', 166.99, { descricao: 'Assentamento de cerâmica esmaltada 10x10 (inclusive capiaços)', quantidade: 30 }),
        item('em', '2.6', 52.87, { descricao: 'Emboço com argamassa de cal hidratada e areia 1:3', quantidade: 30 }),
        item('rg', '2.5', 21.75, { descricao: 'Regularização de superfícies com argamassa ACIII', quantidade: 30 }),
        item('jt', '2.8', 37.81, { descricao: 'Junta de movimentação com mastique e cordão de polietileno', quantidade: 2525, unidade: 'm' }),
      ],
    };
    const r = regrasSugeridas(o);
    const de = (nome: string) => r.find((x) => x.nome === nome)?.etapas.sort();
    expect(de('Rejunte')).toEqual(['as', 'r2']);
    expect(de('Cimento')).toEqual(['em']);
    expect(de('Disco de corte')).toEqual(['r1']);
    expect(de('Cal hidratada')).toEqual(['em']);
    expect(de('Argamassa colante / industrializada')).toEqual(['as', 'rg']);
    expect(de('Mastique / selante PU')).toEqual(['jt']);
  });

  it('material sem regra vai para o rateio geral e aparece na lista de sem regra', () => {
    const o = obra();
    o.regrasInsumo = regrasSugeridas(o);
    o.lancamentos = [{ ...desp('x', '2026-05-10', 500, 'material'), descricao: 'Lona plástica preta' }];
    const [a] = apropriarDespesas(o, '2026-05-31');
    expect(a.regra).toBeUndefined();
    expect(a.partes.size).toBe(4);
    expect(despesasSemRegra(o, '2026-05-31')[0]).toMatchObject({ palavra: 'lona', valor: 500 });
  });

  it('palavras: plural, acento e prefixo com *', () => {
    expect(casaPalavra('Sacos de CIMENTOS', 'cimento')).toBe(true);
    expect(casaPalavra('Calha de alumínio', 'cal')).toBe(false);
    expect(casaPalavra('Vergalhão CA-50 10mm', 'vergalh*')).toBe(true);
    expect(casaPalavra('Argamassa AC-III 20 kg', 'ac iii')).toBe(true);
  });
});

describe('equipamentos locados nas composições', () => {
  it('bomba e vibrador vão para o concreto; andaime vai para as etapas que usam andaime', () => {
    const o: Obra = {
      ...base(),
      itens: [
        item('con', '5.1', 600, { descricao: 'Concreto usinado fck 30 MPa, lançado e adensado', quantidade: 40, unidade: 'm³' }),
        item('alv', '5.2', 60, { descricao: 'Alvenaria de tijolo cerâmico', quantidade: 300 }),
        item('pin', '5.3', 20, { descricao: 'Pintura acrílica', quantidade: 600 }),
      ],
      medicoes: ['con', 'alv', 'pin'].map((id, k) => ({ id: `m${k}`, data: '2026-05-20', itemId: id, percentual: 50 })),
    };
    o.regrasInsumo = regrasSugeridas(o);
    o.lancamentos = [
      { ...desp('b', '2026-05-12', 1200, 'equipamento'), descricao: 'Locação bomba de concreto' },
      { ...desp('v', '2026-05-12', 150, 'equipamento'), descricao: 'Aluguel vibrador de imersão' },
      { ...desp('a', '2026-05-12', 900, 'equipamento'), descricao: 'Aluguel de andaime tubular' },
      { ...desp('t', '2026-05-12', 800, 'material'), descricao: 'Tijolo 8 furos milheiro' },
    ];
    const [b, v, a, t] = apropriarDespesas(o, '2026-05-31');
    expect([...b.partes.keys()]).toEqual(['con']);
    expect([...v.partes.keys()]).toEqual(['con']);
    // andaime: alvenaria 150 m² e pintura 300 m² no mês (1 m²/m² cada) → 1/3 e 2/3
    expect(a.partes.get('alv')).toBeCloseTo(300);
    expect(a.partes.get('pin')).toBeCloseTo(600);
    expect(a.partes.get('con')).toBeUndefined();
    expect([...t.partes.keys()]).toEqual(['alv']);
  });

  it('andaime e caçamba com item próprio na planilha vão para esse item', () => {
    const o: Obra = {
      ...base(),
      itens: [
        item('and', '1.7', 24891, { descricao: 'Aluguel mensal de andaime suspenso / fachadeiro', unidade: 'vb' }),
        item('cac', '1.10', 3198, { descricao: 'Remoção de material em caçambas estacionárias', unidade: 'vb' }),
        item('rej', '2.10', 21.18, { descricao: 'Repasse de rejunte em revestimento cerâmico', quantidade: 3185 }),
      ],
    };
    const r = regrasSugeridas(o);
    expect(r.find((x) => x.nome?.startsWith('Andaime'))?.etapas).toEqual(['and']);
    expect(r.find((x) => x.nome?.startsWith('Caçamba'))?.etapas).toEqual(['cac']);
    o.regrasInsumo = r;
    o.lancamentos = [{ ...desp('a', '2026-03-05', 5000, 'equipamento'), descricao: 'Locação balancim elétrico março' }];
    expect([...apropriarDespesas(o, '2026-03-31')[0].partes.keys()]).toEqual(['and']);
  });
});

describe('EPI e trabalho em altura', () => {
  it('EPI vai para todos os serviços de execução pelo valor; corda e cinto vão com o balancim', () => {
    const o: Obra = {
      ...base(),
      itens: [
        item('and', '1.7', 24891, { descricao: 'Aluguel mensal de andaime suspenso / fachadeiro', unidade: 'vb' }),
        item('rej', '2.10', 20, { descricao: 'Repasse de rejunte em revestimento cerâmico', quantidade: 1000 }),
        item('jt', '2.8', 40, { descricao: 'Junta de movimentação com mastique e cordão de polietileno', quantidade: 500, unidade: 'm' }),
      ],
      medicoes: [
        { id: 'm1', data: '2026-03-20', itemId: 'rej', percentual: 10 }, // R$ 2.000
        { id: 'm2', data: '2026-03-20', itemId: 'jt', percentual: 10 }, // R$ 2.000
      ],
    };
    o.regrasInsumo = regrasSugeridas(o);
    o.lancamentos = [
      { ...desp('b', '2026-03-05', 300, 'material'), descricao: 'Bota de segurança e capacete' },
      { ...desp('c', '2026-03-05', 500, 'material'), descricao: 'Cinto paraquedista e talabarte' },
      { ...desp('d', '2026-03-05', 100, 'material'), descricao: 'Cordão de polietileno 10 mm' },
    ];
    const [epi, alt, cord] = apropriarDespesas(o, '2026-03-31');
    expect(epi.regra?.nome).toBe('EPI e fardamento');
    expect(epi.partes.get('rej')).toBeCloseTo(150);
    expect(epi.partes.get('jt')).toBeCloseTo(150);
    expect([...alt.partes.keys()]).toEqual(['and']);
    expect([...cord.partes.keys()]).toEqual(['jt']); // cordão (delimitador) não é corda
  });
});

describe('consumo acumulado e índice real', () => {
  const villa = (): Obra => ({
    ...base(),
    itens: [
      item('as', '2.7', 167, { descricao: 'Assentamento de cerâmica esmaltada 10x10', quantidade: 100 }),
      item('rj', '2.10', 21, { descricao: 'Repasse de rejunte em revestimento cerâmico', quantidade: 3000 }),
      item('hd', '2.13', 7.4, { descricao: 'Pintura hidrofugante silano-siloxano, 02 demãos', quantidade: 3000 }),
    ],
    medicoes: [],
  });

  it('rejunte comprado é dividido pelo consumo acumulado e a divisão se atualiza com a produção', () => {
    const o = villa();
    o.regrasInsumo = regrasSugeridas(o);
    o.lancamentos = [{ ...desp('r', '2026-02-10', 1000, 'material'), descricao: 'Rejunte cinza', quantidade: 200, unidade: 'kg' }];
    // nada executado: vai pelo consumo orçado (100 × 0,8 e 3000 × 0,8)
    let a = apropriarDespesas(o, '2026-02-28')[0];
    expect(a.criterio).toBe('orcado');
    expect(a.partes.get('as')).toBeCloseTo(1000 * (80 / 2480));
    // março: só o repasse de rejunte andou → todo o rejunte comprado vai para ele
    const o2 = { ...o, medicoes: [{ id: 'm', data: '2026-03-15', itemId: 'rj', percentual: 10 }] };
    a = apropriarDespesas(o2, '2026-03-31')[0];
    expect(a.criterio).toBe('consumo');
    expect(a.partes.get('rj')).toBeCloseTo(1000);
    // abril: a cerâmica também andou → a divisão é refeita pelo acumulado
    const o3 = { ...o2, medicoes: [...o2.medicoes, { id: 'm2', data: '2026-04-10', itemId: 'as', percentual: 50 }] };
    a = apropriarDespesas(o3, '2026-04-30')[0];
    // rj 300 m² × 0,8 = 240 kg · as 50 m² × 0,8 = 40 kg
    expect(a.partes.get('rj')).toBeCloseTo(1000 * (240 / 280));
    expect(a.partes.get('as')).toBeCloseTo(1000 * (40 / 280));
  });

  it('índice real = quantidade comprada ÷ quantidade executada', () => {
    const o = villa();
    o.regrasInsumo = regrasSugeridas(o);
    o.medicoes = [{ id: 'm', data: '2026-03-15', itemId: 'hd', percentual: 10 }]; // 300 m²
    o.lancamentos = [
      { ...desp('h1', '2026-03-01', 1100, 'material'), descricao: 'Hidrofugante silano-siloxano', quantidade: 72, unidade: 'L' },
      { ...desp('h2', '2026-03-20', 1100, 'material'), descricao: 'Hidrofugante silano-siloxano', quantidade: 72, unidade: 'L' },
    ];
    const ind = indicesInsumo(o, '2026-03-31').find((x) => x.regra.nome === 'Hidrofugante')!;
    expect(ind.qtdComprada).toBe(144);
    expect(ind.indiceReal).toBeCloseTo(144 / 300); // 0,48 L/m² contra 0,4 de referência
    expect(ind.fatorReal).toBeCloseTo(144 / 120);
    expect(ind.custoPorUnidade).toBeCloseTo(2200 / 300);
  });
});
