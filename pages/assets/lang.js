// Redirect before the English page renders, unless the visitor has chosen English.
if (document.documentElement.lang === 'en') {
  try {
    const picked = localStorage.getItem('site-lang')
    if (picked === 'zh' || (!picked && navigator.language.startsWith('zh'))) location.replace('zh/')
  } catch { /* Without storage, stay on this page. */ }
}

document.addEventListener('DOMContentLoaded', () => {
  for (const link of document.querySelectorAll('a[data-lang]')) {
    link.addEventListener('click', () => {
      try {
        localStorage.setItem('site-lang', link.dataset.lang)
      } catch {
        /* Without storage the browser language decides on every visit. */
      }
    })
  }
})
