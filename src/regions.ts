type TextItem = {str: string; transform: number[]}
export function extractRegions(items: (TextItem | object)[], source_page: number) {
  const tokens = items.flatMap(item => 'str' in item && 'transform' in item
    ? [{text: String(item.str).trim(), x: (item.transform as number[])[4], y: (item.transform as number[])[5]}] : [])
    .filter(token => token.text)
  const headers = tokens.filter(t => /^ORDEM DE PRODUÇÃO$/i.test(t.text)).sort((a,b) => b.y-a.y)
  return (headers.length ? headers : [{x:120,y:0}]).map((header, index) => {
    const at = (min: number, max: number, offset: number, tolerance = 3) => header.y
      ? tokens.filter(t => t.x >= min && t.x < max && Math.abs(header.y - t.y - offset) <= tolerance)
        .sort((a,b) => a.x-b.x).map(t => t.text).join(' ') : ''
    const print = tokens.find(t => t.x > 520 && t.y < header.y-100 && t.y > (headers[index+1]?.y ?? 0)
      && /^\d{2}\/\d{2}\/\d{4}$/.test(t.text))
    const op = at(410,580,37).replace(/\s/g,'')
    return {
      op_number: /^\d+$/.test(op) ? op : '', pedido: at(410,580,68), cliente: at(410,580,81),
      artigo: at(77,150,34), artigo_descricao: at(12,230,52), sit: at(150,218,34),
      cor: at(218,275,34), tear: at(12,77,34), metros: at(65,135,80),
      rolo_urdume: at(140,202,82), item: at(206,238,82), numero_peca: at(244,280,82),
      ligamento: at(280,380,81), batidas: at(285,350,33),
      padronagem: at(230,385,52).replace(/^PADRONAGEM\s*/i,''),
      printed_on: print?.text.split('/').reverse().join('-') ?? '',
      delivery_date:'', source_page, source_region: index+1, selected: true,
      warning: !header.y ? 'Cabeçalho ilegível. Confira o PDF e preencha os campos.' :
        !op ? 'Número da OP ilegível. Confira o código no PDF.' : ''
    }
  })
}
export function parseMetres(input: string) {
  const value = input.trim()
  if (!/^(?:\d+(?:[.,]\d{1,3})?|\d{1,3}(?:\.\d{3})+,\d{1,3})$/.test(value)) return NaN
  return Number(value.includes(',') ? value.replace(/\./g,'').replace(',','.') : value)
}
export type Draft = ReturnType<typeof extractRegions>[number]
