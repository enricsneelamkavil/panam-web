### chromium — 1000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":1000,"storageUsageBytes":888832,"storageQuotaBytes":10738307072,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 0.60 | 0.50 | 2.70 | 3 | 0 |
| bulk-insert | 14.90 | 14.90 | 14.90 | 1 | 0 |
| paginated-cursor-50 | 1.60 | 1.50 | 1.90 | 5 | 0 |
| paginated-getAll-then-slice-50 | 15.40 | 15.00 | 16.80 | 5 | 0 |
| date-range-1-month | 0.20 | 0.10 | 0.30 | 5 | 0 |
| date-range-full | 17.30 | 16.50 | 18.70 | 5 | 0 |
| account-filter | 2.60 | 2.40 | 2.70 | 5 | 0 |
| category-filter | 0.30 | 0.20 | 0.40 | 5 | 0 |

### chromium — 10000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":10000,"storageUsageBytes":6578176,"storageQuotaBytes":10743996416,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 0.70 | 0.60 | 0.90 | 3 | 0 |
| bulk-insert | 209.50 | 209.50 | 209.50 | 1 | 0 |
| paginated-cursor-50 | 1.70 | 1.60 | 2.00 | 5 | 0 |
| paginated-getAll-then-slice-50 | 148.00 | 146.90 | 158.50 | 5 | 0 |
| date-range-1-month | 0.70 | 0.60 | 0.80 | 5 | 0 |
| date-range-full | 158.50 | 151.00 | 163.50 | 5 | 0 |
| account-filter | 22.60 | 22.20 | 22.70 | 5 | 0 |
| category-filter | 2.80 | 2.70 | 2.80 | 5 | 0 |

### chromium — 50000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":50000,"storageUsageBytes":31117312,"storageQuotaBytes":10768535552,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 0.60 | 0.50 | 7.80 | 3 | 0 |
| bulk-insert | 808.10 | 808.10 | 808.10 | 1 | 0 |
| paginated-cursor-50 | 1.70 | 1.70 | 1.80 | 5 | 0 |
| paginated-getAll-then-slice-50 | 732.50 | 720.90 | 741.90 | 5 | 0 |
| date-range-1-month | 2.10 | 2.00 | 40.10 | 5 | 0 |
| date-range-full | 761.10 | 758.80 | 825.20 | 5 | 0 |
| account-filter | 105.70 | 104.70 | 107.40 | 5 | 0 |
| category-filter | 14.40 | 13.80 | 15.00 | 5 | 0 |

### chromium — 100000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":100000,"storageUsageBytes":61865984,"storageQuotaBytes":10799284224,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 0.60 | 0.50 | 4.50 | 3 | 0 |
| bulk-insert | 1765.20 | 1765.20 | 1765.20 | 1 | 0 |
| paginated-cursor-50 | 1.70 | 1.50 | 1.90 | 5 | 0 |
| paginated-getAll-then-slice-50 | 1522.20 | 1469.00 | 1555.40 | 5 | 0 |
| date-range-1-month | 3.80 | 3.70 | 4.10 | 5 | 0 |
| date-range-full | 1589.40 | 1581.60 | 1612.70 | 5 | 0 |
| account-filter | 224.70 | 217.30 | 230.80 | 5 | 0 |
| category-filter | 26.30 | 26.10 | 26.50 | 5 | 0 |

### webkit — 1000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":1000,"storageUsageBytes":468145,"storageQuotaBytes":1048576000,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 2.00 | 1.00 | 5.00 | 3 | 0 |
| bulk-insert | 29.00 | 29.00 | 29.00 | 1 | 0 |
| paginated-cursor-50 | 2.00 | 1.00 | 2.00 | 5 | 0 |
| paginated-getAll-then-slice-50 | 2.00 | 2.00 | 3.00 | 5 | 0 |
| date-range-1-month | 0.00 | 0.00 | 1.00 | 5 | 0 |
| date-range-full | 4.00 | 4.00 | 4.00 | 5 | 0 |
| account-filter | 1.00 | 0.00 | 1.00 | 5 | 0 |
| category-filter | 0.00 | 0.00 | 1.00 | 5 | 0 |

### webkit — 10000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":10000,"storageUsageBytes":5143850,"storageQuotaBytes":1048576000,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 1.00 | 0.00 | 2.00 | 3 | 0 |
| bulk-insert | 266.00 | 266.00 | 266.00 | 1 | 0 |
| paginated-cursor-50 | 2.00 | 1.00 | 2.00 | 5 | 0 |
| paginated-getAll-then-slice-50 | 20.00 | 20.00 | 22.00 | 5 | 0 |
| date-range-1-month | 0.00 | 0.00 | 1.00 | 5 | 0 |
| date-range-full | 46.00 | 44.00 | 46.00 | 5 | 0 |
| account-filter | 7.00 | 6.00 | 7.00 | 5 | 0 |
| category-filter | 1.00 | 1.00 | 1.00 | 5 | 0 |

### webkit — 50000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":50000,"storageUsageBytes":28546898,"storageQuotaBytes":1048576000,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 1.00 | 0.00 | 1.00 | 3 | 0 |
| bulk-insert | 1462.00 | 1462.00 | 1462.00 | 1 | 0 |
| paginated-cursor-50 | 2.00 | 1.00 | 2.00 | 5 | 0 |
| paginated-getAll-then-slice-50 | 107.00 | 101.00 | 109.00 | 5 | 0 |
| date-range-1-month | 1.00 | 1.00 | 3.00 | 5 | 0 |
| date-range-full | 245.00 | 243.00 | 259.00 | 5 | 0 |
| account-filter | 33.00 | 32.00 | 33.00 | 5 | 0 |
| category-filter | 4.00 | 4.00 | 5.00 | 5 | 0 |

### webkit — 100000 transactions (ACTUAL BROWSER native IndexedDB; NOT simulated)

extra: {"txCount":100000,"storageUsageBytes":75337185,"storageQuotaBytes":1048576000,"persisted":false,"userAgent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 1.00 | 0.00 | 1.00 | 3 | 0 |
| bulk-insert | 3107.00 | 3107.00 | 3107.00 | 1 | 0 |
| paginated-cursor-50 | 2.00 | 1.00 | 2.00 | 5 | 0 |
| paginated-getAll-then-slice-50 | 208.00 | 206.00 | 209.00 | 5 | 0 |
| date-range-1-month | 1.00 | 1.00 | 2.00 | 5 | 0 |
| date-range-full | 522.00 | 515.00 | 536.00 | 5 | 0 |
| account-filter | 69.00 | 68.00 | 78.00 | 5 | 0 |
| category-filter | 9.00 | 9.00 | 16.00 | 5 | 0 |
