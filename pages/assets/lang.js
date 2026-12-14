// Remember the language a visitor picks, so the English page stops sending a Chinese browser to the Chinese one.
for (const link of document.querySelectorAll('a[data-lang]')) {
  link.addEventListener('click', () => {
    try {
      localStorage.setItem('site-lang', link.dataset.lang)
    } catch {
      /* Without storage the browser language decides on every visit. */
    }
  })
}
