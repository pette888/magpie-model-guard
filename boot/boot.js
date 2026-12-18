async function connect(){
  const theme = await Promise.resolve(window.magpie?.ready).catch(()=>null)
  const options = await Promise.resolve(window.magpie?.options?.get?.()).catch(()=>null)
  const port = Number(options?.port) || 3486
  if (Number.isInteger(port) && port > 1023 && port <= 65535)
    location.replace("http://127.0.0.1:"+port+"/?theme="+(theme?.dark?"dark":"light")+"&lang="+encodeURIComponent(theme?.lang||"zh"))
}
connect()
