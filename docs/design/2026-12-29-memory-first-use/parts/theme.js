/* ?theme=light shows the light tokens; mockup.js keeps the parameter across data-goto. */
if (new URLSearchParams(location.search).get('theme') === 'light') {
  document.documentElement.dataset.theme = 'light'
}
