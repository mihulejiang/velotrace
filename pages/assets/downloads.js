// Keep the release page available when GitHub limits requests or a platform asset is missing.
async function linkLatestInstallers() {
  const response = await fetch('https://api.github.com/repos/mihulejiang/velotrace/releases/latest')
  if (!response.ok) return
  const { assets } = await response.json()
  if (!Array.isArray(assets)) return
  for (const link of document.querySelectorAll('a[data-installer]')) {
    const asset = assets.find(({ name }) => name.startsWith('VeloTrace-') && name.endsWith(link.dataset.installer))
    if (asset) {
      link.href = asset.browser_download_url
      link.textContent = link.dataset.label
    }
  }
}
linkLatestInstallers().catch(() => { /* The links already point to the latest release. */ })
