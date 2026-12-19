// 通过实际可访问名称点击新版分组或紧凑导航，避免选中业务页面内的同名按钮。
async function openView(js, label) {
  const selector = 'aside[aria-label="主导航"] button[aria-label="' + label + '"]'
  const found = await js(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)})
    if (!button || !button.getClientRects().length || button.disabled) return false
    button.scrollIntoView({ block:'nearest' })
    button.click()
    return true
  })()`)
  if (!found) throw Error('找不到可用的导航项 ' + label)
}
module.exports = { openView }
