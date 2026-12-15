// Split whole rupees and paise so a half-paise GST tie never depends on
// the binary approximation of 0.09. Each tax component rounds separately.
export function gstComponent(taxableValue) {
  const paise = Math.round(taxableValue * 100)
  const whole = Math.floor(paise / 100)
  return (whole * 9 + Math.floor(((paise % 100) * 9 + 50) / 100)) / 100
}

// Compare only the reviewed fields. The server always computes its own invoice.
export function invoiceReview(buyer, destination, lines, totals) {
  return JSON.stringify([
    buyer?.Buyer_Name, buyer?.GSTIN, buyer?.Address_Line1, buyer?.Address_Line2,
    buyer?.Address_Line3, buyer?.City_State_Pin, destination?.shipToName, destination?.shipToAddress,
    lines.map(line => {
      const item = line.selectedItem ?? line.item
      return [
        item?.Item_Code, line.storedDescription ?? item?.Description, item?.HSN_Code,
        line.grossRate, line.nonTaxableRate, line.storedPackSize ?? line.bottlesPerBag, line.quantity,
      ]
    }),
    totals.taxableValue, totals.nonTaxableValue, totals.cgst, totals.sgst, totals.total,
  ])
}
