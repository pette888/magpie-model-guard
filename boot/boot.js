async function connect(){
  const theme = await Promise.resolve(window.magpie?.ready).catch(()=>null)
  const options = await Promise.resolve(window.magpie?.options?.get?.()).catch(()=>null)
  const port = Number(options?.port ?? 43876)
  const proxy = window.magpie?.service
  const local = /^(localhost|.+\.localhost|127\.[\d.]+|\[::1\])$/.test(location.hostname)
  if (!proxy && !local && location.hostname) throw new Error("需要喜鹊服务代理 / Magpie service proxy required")
  if (!proxy && (!Number.isInteger(port) || port <= 1023 || port > 65535))
    throw new Error("请检查插件端口 / Invalid plugin port")
  const page = new URL(proxy || "http://127.0.0.1:"+port+"/",location.href)
  if (!["https:","http:"].includes(page.protocol)) throw new Error("Invalid service URL")
  if (!page.pathname.endsWith("/")) page.pathname += "/"
  if (proxy) page.searchParams.set("uiOrigin",location.origin)
  page.searchParams.set("theme",theme?.dark?"dark":"light")
  page.searchParams.set("lang",theme?.lang||"zh")
  function open(provider){
    if (provider?.id) page.searchParams.set("provider",provider.id)
    location.replace(page.href)
  }
  window.magpie?.onAction?.(action=>open(action?.provider))
  open(window.magpie?.context?.provider)
}
connect().catch(error=>{document.querySelector("p").textContent=error.message})
