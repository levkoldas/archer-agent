/** Project-owned broad grouping of the public SEC four-digit SIC taxonomy.
 * Labels deliberately follow SIC divisions and are never presented as GICS. */
export function sectorForSic(sic: string | null): string | null {
  if (!sic || !/^\d{1,4}$/.test(sic)) return null;
  const value = Number(sic.padStart(4, "0"));
  if (value >= 100 && value <= 999) return "Agriculture, forestry & fishing";
  if (value >= 1000 && value <= 1499) return "Mining";
  if (value >= 1500 && value <= 1799) return "Construction";
  if (value >= 2000 && value <= 3999) return "Manufacturing";
  if (value >= 4000 && value <= 4999) return "Transportation, communications & utilities";
  if (value >= 5000 && value <= 5199) return "Wholesale trade";
  if (value >= 5200 && value <= 5999) return "Retail trade";
  if (value >= 6000 && value <= 6799) return "Finance, insurance & real estate";
  if (value >= 7000 && value <= 8999) return "Services";
  if (value >= 9100 && value <= 9729) return "Public administration";
  if (value >= 9900 && value <= 9999) return "Nonclassifiable establishments";
  return null;
}
