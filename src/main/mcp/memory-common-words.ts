/**
 * The words a memory search does not count, unless the query has nothing else. Word lists in
 * English and Portuguese: data for the two locales a memory is written in.
 */
/** Accents folded. */
export const COMMON_WORDS = new Set(
  // English
  (
    'a about after again all also am an and any are aren as at be been before being but by can ' +
    'cannot could couldn did didn do does doesn don down during each every for from had hadn has ' +
    'hasn have haven he her here his how i if in into is isn it its just may me might more most ' +
    'much must my no not of on once one only or other our out over shall she should shouldn so ' +
    'some such than that the their them then there these they this those through to too under up ' +
    'us very was wasn we were weren what when where whether which while who whom whose why will ' +
    'with won would wouldn you your ' +
    // Portuguese
    'ai ali ao aos aquela aquele aquilo aqui as ate cada com como da das de depois do dos e ela ' +
    'elas ele eles em entre era essa esse esta estao estar estava este eu foi foram ha isso isto ' +
    'ja la lhe mais mas menos meu minha muita muito na nao nas no nos nossa nosso num numa o os ' +
    'ou para pela pelas pelo pelos por porque pouco pq pra qual quais quando que quem sao se sem ' +
    'ser seu seus sim so sobre sua suas tambem te tem temos ter tinha toda todas todo todos um ' +
    'uma umas uns voce voces'
  ).split(' ')
)
