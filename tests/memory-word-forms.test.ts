import { describe, expect, it } from 'vitest'
import { formKeys } from '../src/main/mcp/word-forms-core'

// Written before the rule. `a/b` is one pair; the words are test data, invented for this file.
const EN_TRUE = `
test/tests build/builds branch/branches commit/commits merge/merges merged/merge merging/merge
request/requests review/reviews reviewed/review reviewing/review comment/comments file/files
folder/folders page/pages scale/scales scaled/scale scaling/scale query/queries queried/query
entry/entries directory/directories copy/copies copied/copy retry/retried apply/applies
applied/apply run/runs run/running stop/stopped stop/stopping drop/dropped plan/planned plan/planning
log/logged log/logging map/mapped tag/tagged pin/pinned skip/skipping set/setting get/getting
put/putting ship/shipped split/splitting commit/committed commit/committing submit/submitted
use/used use/uses use/using make/making save/saved save/saving close/closed close/closing
move/moved move/moving remove/removed create/created create/creating update/updated update/updating
delete/deleted rename/renamed parse/parsed parse/parsing cache/caches cached/cache
release/released release/releasing resolve/resolved configure/configured share/shared
code/coding name/named store/stored line/lines note/notes type/types typed/type
fix/fixes fixed/fixing box/boxes patch/patches push/pushed push/pushes match/matches matched/matching
class/classes process/processes processed/processing pass/passed miss/missing
call/called call/calling install/installed control/controlled fail/failed failing/fails
open/opened open/opening render/rendered trigger/triggered listen/listening
visit/visited edit/edited editing/edits limit/limited deploy/deployed deploying/deploys
load/loaded load/loading read/reading need/needed need/needs seed/seeded
check/checks checked/checking start/started work/working add/added adding/adds
merge/merged index/indexes status/statuses alias/aliases
die/dying tie/tied lie/lies try/tries die/died
child/children person/people man/men woman/women criterion/criteria index/indices
analysis/analyses write/wrote write/written write/writing send/sent build/built keep/kept
break/broke break/broken choose/chose choose/chosen run/ran make/made take/took take/taken
begin/began begin/beginning find/finds hold/held give/gave give/given think/thought
`
const EN_FALSE = `
new/news port/porta test/testa log/logo use/usar need/needle cover/covery car/caring car/cared
hop/hoped hop/hoping tap/taping plan/plane plans/plane star/stare starring/stare bar/bare
barred/bare din/dine dinner/dine win/wine winning/wine rat/rate rated/rat fat/fate mat/mate
matting/mate hat/hate cap/cape capped/cape not/note noted/not cod/code coded/cod rob/robe
rod/rode tub/tube cub/cube cut/cute pin/pine pinned/pine fin/fine fined/fin spin/spine
rip/ripe strip/stripe grip/gripe slid/slide past/pasted past/pasting tast/taste
good/goods mean/means new/newer count/counter count/county mark/market
net/network pass/password post/poster corn/corner but/butter bus/bush bat/bath
speed/spee
thing/thin evening/even morning/mor
sacred/scare wicked/wick during/dure
migrate/migration migrate/migrations create/creator create/creation creative/create
commit/commitment deploy/deployment build/builder test/tester merge/merger review/reviewer
use/useful use/user users/useless care/careful care/careless parse/parser render/renderer
index/indent report/rapport model/modal modal/mode quite/quiet quit/quite form/from
format/former content/contest context/contest session/section config/confirm
import/important export/expert state/statement host/hostile
serve/service serve/server servant/serve run/rune bit/bite kit/kite sit/site siting/sit
writ/write scar/scare scarred/scare mop/mope mopped/mope slop/slope tot/tote
van/vane man/mane men/mend can/cane canned/cane pan/pane panned/pane
star/starting plan/planet hard/harden car/cart pad/paddle sum/summer let/letter bit/bitter mass/massive lad/ladder cat/cater
`
const PT_TRUE = `
teste/testes página/páginas sessão/sessões função/funções versão/versões ação/ações
configuração/configurações migração/migrações revisão/revisões decisão/decisões botão/botões
padrão/padrões canal/canais local/locais sinal/sinais total/totais painel/painéis nível/níveis
possível/possíveis fácil/fáceis azul/azuis imagem/imagens item/itens jardim/jardins
valor/valores servidor/servidores ponteiro/ponteiros vez/vezes mês/meses país/países
pasta/pastas arquivo/arquivos tarefa/tarefas regra/regras erro/erros dado/dados
migrar/migrou migrar/migrado migrar/migrando migrar/migraram migrar/migrada migrar/migrados
criar/criou criar/criado criar/criada criar/criando criar/criadas criado/criada criados/criadas
testar/testou testar/testando testar/testado mudar/mudou rodar/rodando rodar/rodou
salvar/salvo salvar/salvou salvar/salvando apagar/apagou apagar/apagado gerar/gerado gerar/geraram
usar/usando usar/usado usar/usou usar/usava fechar/fechado fechar/fechou fechar/fechando
enviar/enviado enviar/enviamos publicar/publicado publicar/publiquei ficar/fiquei ficar/ficou
chegar/cheguei começar/comecei começar/começou mostrar/mostrava mostrar/mostravam
corrigir/corrigido corrigir/corrigiu corrigir/corrigindo abrir/abriu abrir/abrindo abrir/aberto
pedir/pedido pedir/pediu pedir/pedindo definir/definido definir/definiu incluir/incluído
sair/saiu sair/saída dividir/dividido exibir/exibindo atribuir/atribuiu
correr/correu correr/correndo comer/comido escrever/escreveu escrever/escrevendo escrever/escrito
mover/movido mover/moveu ler/lendo resolver/resolvido resolver/resolveram
esconder/escondido responder/respondeu entender/entendi receber/recebendo
novo/nova novos/novas aberto/aberta fechado/fechada vazio/vazia certo/certa errado/errada
ativo/ativa ativos/ativas automático/automática único/única público/pública rápido/rápida
lento/lenta pronto/pronta completo/completa correto/correta próximo/próxima último/última
primeiro/primeira perigoso/perigosa duplicado/duplicada escondido/escondida
fazer/fazendo fazer/feito fazer/fez dizer/disse ver/visto pôr/posto
`
const PT_FALSE = `
porta/porto caso/casa para/parar porta/port mato/mata banco/banca ponto/ponta
modo/moda mapa/mapo bolo/bola solo/sola colo/cola fio/fia meio/meia soma/somo foto/fota
carro/carra barro/barra queijo/queixa lote/lota prato/prata
cesto/cesta poço/poça saco/saca ramo/rama lenho/lenha espinho/espinha
cargo/carga mês/mesa par/pará par/parar pó/poder mar/marra cor/corar dor/dourar
pasta/pasto conto/conta lista/listo linha/linho folha/folho pilha/pilho fila/filo
dia/dio tempo/têmpora sala/sal mala/mal bala/bal cala/cal
lado/lar vida/vir nada/nar
mercado/mercê pecado/peça comando/comer quando/quadro mando/manga segundo/seguir
mais/mal mas/ma pois/poço depois/depor país/pai atrás/atrair
após/apor lápis/lapa ônibus/ônix vírus/vira simples/simplificar
migrar/migração criar/criação configurar/configuração testar/testador servir/servidor
publicar/público usar/usuário fechar/fechadura abrir/abertura ler/leitor escrever/escritor
rápido/rapidez certo/certeza novo/novidade ativo/atividade único/unidade
porta/portal porta/portão carta/cartão cão/caos botão/bota limão/lima balão/bala
mão/mãe pão/pau vão/vaga bom/bônus
need/nem tela/telar vela/velar
marca/marco borda/bordo gota/goto horta/horto
caneco/caneca cinto/cinta tábua/tabu secretário/secretaria
físico/fisgar música/museu política/polícia prática/prato
rede/reza gosto/gosta barra/barreira conta/contato porta/porte corte/corta foco/foca troco/troca cheque/chega vale/vala ramo/rumo grupo/garupa campo/campa prazo/praça laço/laca faca/face nota/norte sorte/sorteio pena/pênalti tinta/tinto muro/murro
`

type Pair = [string, string]
const pairs = (list: string): Pair[] =>
  list
    .trim()
    .split(/\s+/)
    .map((pair) => pair.split('/') as Pair)

const sameWord = (a: string, b: string): boolean => {
  const keys = new Set(formKeys(a))
  return formKeys(b).some((key) => keys.has(key))
}

describe('the lists written before the rule', () => {
  const lists = [
    { name: 'English', yes: pairs(EN_TRUE), no: pairs(EN_FALSE), floor: 0.9 },
    { name: 'Portuguese', yes: pairs(PT_TRUE), no: pairs(PT_FALSE), floor: 0.8 }
  ]

  it('holds at least 250 pairs of each kind, none twice', () => {
    for (const kind of ['yes', 'no'] as const) {
      const all = lists.flatMap((list) => list[kind].map((pair) => pair.join('/')))
      expect(all.length).toBeGreaterThanOrEqual(250)
      expect(new Set(all).size).toBe(all.length)
    }
  })

  for (const { name, yes, no, floor } of lists) {
    it(`${name}: at most 2 % of the false pairs are made`, () => {
      const made = no.filter(([a, b]) => sameWord(a, b))
      expect(made.length, made.join(' ')).toBeLessThanOrEqual(Math.floor(no.length * 0.02))
    })

    it(`${name}: the true pairs are found`, () => {
      const missed = yes.filter(([a, b]) => !sameWord(a, b))
      expect(1 - missed.length / yes.length, missed.join(' ')).toBeGreaterThanOrEqual(floor)
    })
  }
})

describe('words that have only themselves', () => {
  it.each([
    'as',
    'use',
    'bus',
    'v2s',
    'utf8',
    'sha256sums',
    'keepPages',
    'getRows',
    'HTMLParser',
    'snake_cases',
    'vite.configs',
    'src/pages',
    'electron-builders',
    'TESTS',
    'AÇÕES'
  ])('%s', (word) => {
    expect(formKeys(word)).toEqual([word])
  })
})

describe('words as the search folds them', () => {
  it('gives one key to a word with and without its accents, in either Unicode form', () => {
    expect(formKeys('Migrações')).toEqual(formKeys('migracoes'))
    expect(formKeys('migrações'.normalize('NFD'))).toEqual(formKeys('migracoes'))
    expect(sameWord('migracoes', 'migração')).toBe(true)
  })

  it('names the word itself first, each key once', () => {
    for (const word of ['classes', 'running', 'criadas', 'queries']) {
      const keys = formKeys(word)
      expect(keys[0]).toBe(word)
      expect(new Set(keys).size).toBe(keys.length)
    }
  })
})

describe('speed', () => {
  const made = (count: number): string[] => {
    const ends = ['', 's', 'ed', 'ing', 'es', 'ado', 'ando', 'ou', 'oes', 'ivas']
    return Array.from({ length: count }, (_, i) => {
      let stem = ''
      for (let n = i; stem.length < 5; n = Math.floor(n / 20))
        stem += 'bcdfglmnprstvaeiouao'[n % 20]
      return stem + ends[i % ends.length]
    })
  }
  const time = (words: string[]): number => {
    const start = performance.now()
    for (const word of words) formKeys(word)
    return performance.now() - start
  }

  it('takes about four times as long for four times the words', () => {
    const small = made(40_000)
    const large = made(160_000)
    time(small)
    const one = Math.min(time(small), time(small), time(small))
    const four = Math.min(time(large), time(large))
    expect(four).toBeLessThan(one * 10 + 50)
    expect(four).toBeLessThan(10_000)
  })
})
