async function connect(){
  const theme = await Promise.resolve(window.magpie?.ready).catch(()=>null)
  const options = await Promise.resolve(window.magpie?.options?.get?.()).catch(()=>null)
  const port = Number(options?.port) || 3486
  if (!Number.isInteger(port) || port <= 1023 || port > 65535) return
  const page = new URL("http://127.0.0.1:"+port+"/")
  page.searchParams.set("theme",theme?.dark?"dark":"light")
  page.searchParams.set("lang",theme?.lang||"zh")
  function open(provider){
    if (provider?.id) page.searchParams.set("provider",provider.id)
    location.replace(page.href)
  }
  window.magpie?.onAction?.(action=>open(action?.provider))
  open(window.magpie?.context?.provider)
}
connect()
