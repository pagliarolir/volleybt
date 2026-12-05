/* Tema scelto nel Profilo → Aspetto, applicato prima che l'app parta (niente lampo del tema sbagliato).
   File esterno e non codice dentro index.html: così la politica di sicurezza dei contenuti può vietare il codice in linea. */
(function () {
  try {
    var c = localStorage.getItem('vbt-theme') || 'auto';
    var t = c === 'auto' ? (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : c;
    var bar = { light: '#f7f7fb', dark: '#14151c', sabbia: '#f8f4ec', notte: '#11182a' }[t];
    if (!bar) { t = 'light'; bar = '#f7f7fb'; }
    document.documentElement.setAttribute('data-theme', t);
    document.querySelector('meta[name="theme-color"]').setAttribute('content', bar);
  } catch (e) {}
})();
