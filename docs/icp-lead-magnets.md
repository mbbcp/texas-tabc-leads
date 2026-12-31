# ICP lead magnets

Free-sample variants for the four buyer segments. Rows stay masked. `/free-sample/` stays no-login.

## Deep links

`/free-sample/?state=TX&vendor=pos`

Optional `metro=houston`. `state` accepts a state code (`TX`) or slug (`texas`). `vendor` accepts the dropdown values, plus `trades`, `build-out`, and `buildout` as aliases for `construction`.

The page canonical is `https://liquorpermitleads.com/free-sample/`, including when a query string is present. `/api/sample-csv` sends `X-Robots-Tag: noindex`. Query-string variants are not separate pages.

## Vendor mapping

Venue category comes from the permit type, using the same category rules as the site, plus a few code overrides where those rules leave a known permit unclassified (Texas BG, Texas NT, Connecticut LIQ-ON and LIQF, Washington beer/wine restaurant, New Jersey seasonal consumption).

| vendor | Who | Rows kept |
|---|---|---|
| pos | POS systems | On-premise restaurants, bars, hotels, private clubs, caterers and event venues |
| merchant | Merchant services | Same as POS |
| distributor | Beverage distributors | Same as POS |
| kitchen | Kitchen / hood equipment | Food-serving permits: restaurants, hotels, caterers and event venues, plus on-premise bar permits. Texas mixed-beverage and wine/beer permits cover both restaurants and bars, so those are included. |
| construction | Construction / build-out trades | All new venues, except temporary nonprofit events and non-venue permits (wholesale, tobacco, shipper, brand registration) |
| insurance | Commercial insurance | Same as construction |
| other or blank | Other | No venue filter |

## Metro and fallback

If `metro` is supplied, the filter starts from that metro's masked samples. Otherwise it uses the statewide masked samples, including the metro sample rows already published in the public summary.

If the vendor filter leaves fewer than 3 masked rows, the result falls back to the statewide sample and the email says so. The CSV marks that with `X-Sample-Filter: fallback-state`.

The all-states email is a count by state. It is not filtered by vendor. The email says to choose one state for a filtered sample.

## CSV

`/api/sample-csv?state=TX&vendor=pos`
`/api/sample-csv?state=TX&metro=houston&vendor=construction`

Columns are unchanged. Street address stays "Subscribers only". Business names stay masked.
