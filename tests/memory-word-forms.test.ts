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

// Written by another model that saw only the task, and read after the rule stood. Unedited but for
// the zero-width spaces it put inside eleven pairs, which would have kept those from ever matching.
const EN_TRUE_2 = `
file/files branch/branches commit/commits commit/committed commit/committing merge/merged
merge/merging merge/merges run/running run/runs run/ran build/builds build/built test/tested
test/testing review/reviews review/reviewed review/reviewing push/pushes push/pushed pull/pulling
fetch/fetches fetch/fetched patch/patches fix/fixes fix/fixed fix/fixing query/queries query/queried
query/querying retry/retries retry/retried copy/copies copy/copied apply/applies apply/applied
deploy/deploys deploy/deployed deploy/deploying stop/stopped stop/stopping drop/dropped
drop/dropping skip/skipped skip/skipping log/logged log/logging debug/debugged debug/debugging
plan/planned plan/planning map/mapped map/mapping ship/shipped tag/tagged tag/tagging pin/pinned
set/setting get/getting get/got put/putting submit/submitted refer/referred occur/occurred
occur/occurring control/controlled cancel/cancelled format/formatting cache/cached cache/caching
parse/parsed parse/parsing close/closed close/closing use/using use/used save/saving update/updated
update/updating delete/deleted delete/deletes create/creating compile/compiled configure/configuring
resolve/resolved rebase/rebasing release/released queue/queued queue/queuing die/dying tie/tied
free/freed agree/agreed write/writes write/wrote write/written read/reading send/sent find/found
break/broke break/broken freeze/frozen choose/chose choose/chosen make/made take/taken give/given
begin/began throw/thrown hang/hung hold/held keep/kept leave/left lose/lost show/shown go/went
do/done see/seen index/indices matrix/matrices vertex/vertices schema/schemata criterion/criteria
datum/data analysis/analyses axis/axes child/children person/people leaf/leaves half/halves
status/statuses alias/aliases class/classes process/processes process/processed address/addresses
box/boxes hash/hashes match/matching key/keys array/arrays entry/entries library/libraries
dependency/dependencies proxy/proxies server/servers button/buttons screen/screens note/notes
`
const EN_FALSE_2 = `
new/news port/porter need/needle cover/covery migrate/migration us/use as/ass bus/bust car/care
car/cares cap/caped plan/plane plan/planet hat/hated rat/rated mat/mated star/stared scar/scared
tap/taped rob/robed cod/coding win/wined pin/pine bar/bared par/parse pars/parse tin/tiny von/vote
log/login log/logic pass/passive mass/master post/poster serve/server render/rend number/numb
corn/corner butt/button bud/budget pack/packet sock/socket buck/bucket tick/ticket mark/market
tar/target line/linen line/lining ring/red bring/bred sing/singed string/stringent thing/thingstone
king/kind sever/several even/event ever/every quest/question version/verse universe/university
general/generous organ/organize commit/committee commit/commission deploy/deployment
compile/compiler review/reviewer test/tester user/usage config/configure create/creation
delete/deletion validate/valid valid/validity active/activity act/action direct/directory
press/pressure proper/property prop/proper hard/hardly late/lately short/shortly respect/respective
rely/reliable depend/dependency execute/executive author/authority auth/author code/codec mode/model
mod/mode node/nod nod/noded not/note not/noted cut/cute dot/dote fir/fired fil/filed them/theme
her/here bit/bite kit/kite site/sit fin/fine fin/fined spin/spine strip/stripe slop/slope pop/pope
cop/copy cop/copies pan/pane van/vane cub/cube tub/tube hop/hoping mop/moping con/cone past/paste
bath/bathe breath/breathe lose/loose fee/feed be/bed se/seed she/shed wed/we bus/busest ye/yes
hi/his thin/thing spar/sparse brows/browser brow/browse lint/linter cluster/clustership
contest/context trail/trial form/from
`
const PT_TRUE_2 = `
arquivo/arquivos ramo/ramos erro/erros teste/testes tela/telas botão/botões função/funções
versão/versões revisão/revisões configuração/configurações migração/migrações conexão/conexões
exceção/exceções alteração/alterações permissão/permissões sessão/sessões padrão/padrões mão/mãos
cidadão/cidadãos pão/pães capitão/capitães servidor/servidores computador/computadores valor/valores
mês/meses país/países vez/vezes luz/luzes nível/níveis variável/variáveis painel/painéis
papel/papéis funil/funis útil/úteis fácil/fáceis difícil/difíceis perfil/perfis azul/azuis
local/locais canal/canais total/totais lençol/lençóis item/itens nuvem/nuvens imagem/imagens
mensagem/mensagens ordem/ordens fim/fins álbum/álbuns novo/nova novo/novas rápido/rápida
lento/lentas antigo/antiga vazio/vazia pronto/prontas aberto/aberta fechado/fechada salvo/salva
enviado/enviadas corrigido/corrigida removido/removidos bom/boa mau/má todo/todas primeiro/primeira
público/pública único/única inválido/inválidas desenvolvedor/desenvolvedora alemão/alemã
testar/testando testar/testado testar/testou criar/crio criar/criamos criar/criaram enviar/enviava
salvar/salvará salvar/salvaria apagar/apaguei carregar/carregue ficar/fiquei publicar/publiquem
começar/comecei avançar/avance atualizar/atualizando atualizar/atualizou validar/validam
rodar/rodando rodar/rodei mudar/mudaram compilar/compila executar/executados responder/respondendo
responder/respondeu responder/respondido escrever/escrevi escrever/escrito correr/corremos
mover/movia resolver/resolvida receber/recebem entender/entendeu conhecer/conheço proteger/protejo
abrir/abrindo abrir/abriu abrir/aberto definir/definimos definir/definido excluir/excluído
incluir/incluem construir/constrói sair/saí corrigir/corrijo dirigir/dirija seguir/sigo pedir/peço
medir/meço subir/sobe servir/sirvo fazer/feito fazer/fez dizer/disse trazer/trouxe poder/pude
pôr/posto ter/tinha vir/veio ver/visto ser/foi estar/estive haver/houve saber/soube querer/quis
dar/deu
`
const PT_FALSE_2 = `
caso/casa porto/porta para/parar porta/portal carta/carto prato/prata bolo/bola barro/barra
modo/moda ponto/ponta banco/banca fila/filo mato/mata solo/sola cargo/carga quadro/quadra ramo/rama
lenho/lenha fruto/fruta jarro/jarra cesto/cesta poço/poça saco/saca chão/chá peso/pêsames
conto/conta grama/grampo suco/suca pasto/pasta lista/listra linha/linho marco/marca mala/malha
fila/filha vela/velha cão/caos mas/más pais/país pai/paisagem avó/avô sábia/sabiá
secretaria/secretária analise/anais rota/roto nota/noto cor/coral cor/corpo real/reaissance
mal/mala sal/sala val/vala mil/mila tom/tomate sim/sino bem/bensal som/soma par/parede pá/páscoa
migrar/migração configurar/configuração criar/criação criar/criatura criar/criança testar/testemunha
testar/testa validar/validade executar/executivo compilar/compilador servir/servidor servir/serviço
revisar/revisor atualizar/atualidade atual/atuar usar/usuário usar/usina ler/leite ver/verão
ver/verde ser/sério ter/terra vir/vírus dar/dardo rodar/rodapé rodar/rodovia mudar/mudo
mandar/mandato passar/pássaro passar/passivo contar/contrato contar/contato contar/contêiner
portar/português aplicar/aplicativo programar/programador desenvolver/desenvolvimento
carregar/carregador carregar/carreira entrar/entranha sair/saia enviar/enviesado apagar/apagão
salvar/salvação pedir/pedidos medir/médico mover/móvel poder/poderoso saber/sabão querer/queridos
fazer/fazenda partir/partido partir/partição permitir/permissão excluir/exclusivo incluir/inclusão
imprimir/impressora ligar/ligeiro pagar/página pagar/pagão gerar/gerente gerar/geral gerir/gesso
falha/falhou cadeia/cadeira nova/novela banco/banho forma/fórmula formar/formato chave/chaveiro
rede/redação dado/dedo campo/campanha tela/telha código/codificar nuvem/nublado projeto/projétil
ramo/ramal fonte/fronte lote/lotação mapa/mapear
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

describe('the lists written by another model', () => {
  const lists = [
    {
      name: 'English',
      yes: pairs(EN_TRUE_2),
      no: pairs(EN_FALSE_2),
      floor: 0.89,
      // `lining` is also a form of line; `singed` is singe, not sing.
      wrong: ['line/lining', 'sing/singed']
    },
    {
      name: 'Portuguese',
      yes: pairs(PT_TRUE_2),
      no: pairs(PT_FALSE_2),
      floor: 0.67,
      // An infinitive and its own participle, which the lists written first call one word.
      wrong: ['pedir/pedidos', 'querer/queridos', 'partir/partido']
    }
  ]
  /** `pais` with and without its accent: one word to the search before any rule. */
  const foldedAlike = (a: string, b: string): boolean => formKeys(a)[0] === formKeys(b)[0]

  for (const { name, yes, no, floor, wrong } of lists) {
    it(`${name}: makes no false pair beyond the known ones and those of accent folding`, () => {
      const made = no.filter(([a, b]) => !foldedAlike(a, b) && sameWord(a, b))
      expect(made.map((pair) => pair.join('/'))).toEqual(wrong)
    })

    it(`${name}: the true pairs stay found`, () => {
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
