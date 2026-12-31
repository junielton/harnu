/**
 * Which words are forms of one word, in English and Portuguese, not knowing which of the two a word
 * is in. Inflection only, and careful before complete: a false pair lifts a wrong page.
 *
 * A word's keys are the word itself, folded as the search folds it, and the base forms it may come
 * from; two words are forms of one word when they share a key. A base no one writes matches nothing,
 * so a rule may offer two (`copi|y`, `comer|comir`); it must not offer a real word of another family.
 */
import { queryWords } from './memory-words-core'

/** Letters only, no `camelCase`: digits and the signs of identifiers leave a word to itself. */
const PLAIN = /^[\p{L}\p{M}]+$/u
const CAMEL = /\p{Ll}\p{Lu}|\p{Lu}\p{Lu}\p{Ll}/u
const NOT_ASCII = /[^\p{ASCII}]/u

/** Words that look inflected and are not, or whose base form is another word. */
const WHOLE = new Set(
  (
    'news this thus goods means series species thanks always across during evening morning ' +
    'nothing ceiling hundred sacred wicked naked mais pais estado caos'
  ).split(' ')
)

/** `form base`, for the forms the rules below miss or get wrong. */
const IRREGULAR = new Map<string, string>()
/** English first, then Portuguese. */
const IRREGULAR_FORMS =
  'run ran,build built,send sent,make made,write wrote written,keep kept,break broke broken,' +
  'choose chose chosen,take took taken,begin began begun,find found,hold held,give gave given,' +
  'think thought,buy bought,bring brought,catch caught,sell sold,tell told,spend spent,say said,' +
  'pay paid,lose lost,know knew known,grow grew grown,throw threw thrown,draw drew drawn,' +
  'drive drove driven,speak spoke spoken,freeze froze frozen,hide hidden,forget forgot forgotten,' +
  'die dying,lie lying,tie tying,agree agreed,free freed,paste pasted pasting,taste tasted tasting,' +
  'waste wasted wasting,child children,person people,woman women,criterion criteria,' +
  'index indices,analysis analyses,' +
  'fazer feito feita feitos feitas fez,dizer disse dito,ver visto vendo,ler lido lendo,' +
  'sair saiu saida saidas saindo saido,abrir aberto aberta abertos abertas,' +
  'escrever escrito escrita escritos,cobrir coberto coberta,pagar pago paga pagos,' +
  'ganhar ganho,gastar gasto,aceitar aceito,entregar entregue'

for (const [base, ...forms] of IRREGULAR_FORMS.split(',').map((group) => group.split(' ')))
  for (const form of forms) IRREGULAR.set(form, base)

/** Portuguese adjectives whose -a form is the same word. Nouns in -o and -a are mostly two words. */
const GENDERED = new Set(
  (
    'novo lento certo errado vazio cheio proximo primeiro ultimo aberto fechado correto completo ' +
    'pronto inteiro antigo branco preto claro escuro pequeno alto baixo curto longo direto exato ' +
    'mesmo outro incorreto incompleto'
  ).split(' ')
)

/** The base forms under an English `-ed` or `-ing`, by how English spells them. */
function verb(stem: string, add: (base: string) => void): void {
  if (stem.length < 2 || !/[aeiouy]/.test(stem)) return
  const doubled = /([^aeiou])\1$/.exec(stem)?.[1]
  if (doubled) {
    // `running` is run; `adding` is add; `called` is call, and `controlled` control.
    if (!'lsz'.includes(doubled)) return add(stem.length > 3 ? stem.slice(0, -1) : stem)
    add(stem)
    if (doubled === 'l' && /[aeiouy][^aeiouy]+[aeiouy]/.test(stem)) add(stem.slice(0, -1))
    return
  }
  // One short syllable would have doubled its consonant: `caring` is care, never car.
  if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(stem)) return add(stem + 'e')
  add(stem)
  if (!stem.endsWith('e')) add(stem + 'e')
}

function english(word: string, add: (base: string) => void): void {
  if (word.endsWith('ing')) verb(word.slice(0, -3), add)
  else if (word.endsWith('ied')) add(word.length > 4 ? word.slice(0, -3) + 'y' : word.slice(0, -1))
  // `need`, `speed` and `feed` are not the past of anything.
  else if (word.endsWith('ed') && !word.endsWith('eed')) verb(word.slice(0, -2), add)
}

/** Plurals of both languages: every one of them ends in `s`. */
function plural(word: string, add: (base: string) => void): void {
  if (!word.endsWith('s') || word.endsWith('ss')) return
  const cut = (letters: number, ending = ''): void => add(word.slice(0, -letters) + ending)
  cut(1)
  if (word.length < 5) return
  if (word.endsWith('ies')) cut(3, 'y')
  if (/(?:ss|x|zz|ch|sh|o|us|as|es|is)es$|zes$/.test(word)) cut(2)
  // Portuguese `-r` nouns. The lengths keep `cares` from car and `stares` from star.
  if (word.length >= (word.endsWith('ores') ? 6 : 7) && /[aeio]res$/.test(word)) cut(2)
  if (/(?:oes|aes)$/.test(word)) cut(3, 'ao')
  if (/(?:ais|ois|uis)$/.test(word)) cut(2, 'l')
  if (word.endsWith('eis')) {
    cut(2, 'l')
    cut(3, 'il')
  }
  if (/[eiou]ns$/.test(word)) cut(2, 'm')
}

/**
 * Portuguese verb endings that no noun or other tense shares too often, and the infinitives they
 * come from. The present in -a, -o and -e is left out: `para` is not parar.
 */
const VERB_ENDINGS: [RegExp, string[]][] = [
  [/quei$/, ['car']],
  [/guei$/, ['gar']],
  [/cei$/, ['car']],
  [/ei$/, ['ar']],
  [/(?:ad[oa]s?|ando|ou|aram|avam?|amos|armos|arao)$/, ['ar']],
  [/(?:endo|eram|eu|emos)$/, ['er']],
  [/(?:indo|iram|iu|imos)$/, ['ir']],
  [/id[oa]s?$/, ['er', 'ir']]
]

function portuguese(word: string, add: (base: string) => void): void {
  for (const [ending, infinitives] of VERB_ENDINGS) {
    const found = ending.exec(word)
    if (!found) continue
    const stem = word.slice(0, found.index)
    // `lado`, `dado`, `vida` and `modo` keep to themselves; `usado` is usar.
    const short = found[0].endsWith('quei') ? 2 : /^[aeiou]/.test(stem) ? 2 : 3
    if (stem.length >= short && /[aeiou]/.test(stem)) for (const end of infinitives) add(stem + end)
    break
  }
  const masculine = word.replace(/s$/, '').replace(/a$/, 'o')
  if (masculine !== word && (GENDERED.has(masculine) || /..(?:os|iv|ic)o$/.test(masculine)))
    add(masculine)
}

/** The word as the search compares it: lower case, accents folded. */
function folded(word: string): string {
  const lower = word.toLowerCase()
  if (!NOT_ASCII.test(lower)) return lower
  const [key, more] = queryWords(lower).keys
  return key === undefined || more !== undefined ? lower : key
}

/** Whether a word as written can have no other form: a sign, a digit, or capitals that name. */
const namesItself = (word: string): boolean =>
  !PLAIN.test(word) ||
  CAMEL.test(word) ||
  (word === word.toUpperCase() && word !== word.toLowerCase() && word.length > 1)

/** Whether a folded word is too short to have forms, or only looks inflected. */
const onlyItself = (own: string): boolean => own.length <= 3 || WHOLE.has(own)

/**
 * The keys of one word, the word itself first. `word` is as written or as the search folds it; a
 * word in capitals, in `camelCase`, or holding a digit or a sign has only itself, as written.
 */
export function formKeys(word: string): string[] {
  if (namesItself(word)) return [word]
  const own = folded(word)
  if (onlyItself(own)) return [own]
  const keys = [own]
  const add = (base: string): void => {
    if (!keys.includes(base)) keys.push(base)
  }
  const irregular = IRREGULAR.get(own)
  if (irregular !== undefined) {
    add(irregular)
    return keys
  }
  plural(own, add)
  english(own, add)
  portuguese(own, add)
  return keys
}

/**
 * How the inflections of a base start: what is left of it before what they change. The shorter a
 * start, the more words a search reads for nothing, so each ending gives up no more than it must.
 */
function startOf(base: string): string {
  // `usar` and `usou`, `acao` and `acoes`, `util` and `uteis`: two letters change.
  if (/(?:ar|er|ir|ao|il)$/.test(base)) return base.slice(0, -2)
  // `use` and `using`, `copy` and `copies`, `canal` and `canais`, `homem` and `homens`.
  return /[aeoylm]$/.test(base) ? base.slice(0, -1) : base
}

/**
 * How the forms of `word` start, folded: every word that shares a key with it begins with one of
 * these, none of which begins another. None for a word that is exact only. `word` is as written,
 * as for {@link formKeys}: a search looks for its forms where these start, and nowhere else.
 */
export function formStarts(word: string): string[] {
  if (namesItself(word) || onlyItself(folded(word))) return []
  const starts = new Set<string>()
  for (const key of formKeys(word)) {
    for (const [form, base] of IRREGULAR) if (base === key) starts.add(form)
    starts.add(startOf(key))
    // `ficar` and `fiquei`.
    if (key.endsWith('car')) starts.add(key.slice(0, -3) + 'qu')
  }
  const all = [...starts]
  return all.filter((start) => !all.some((other) => other !== start && start.startsWith(other)))
}
