### 1000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":1000,"accounts":7,"events":1237,"recurringPayments":10,"recurringOccurrences":240,"investments":5,"investmentOccurrences":60,"emiInstallments":24,"loanInstallments":60,"splitAllocations":57,"people":2,"backupFileBytes":447958,"backupFileKB":437,"bytesPerTx":448,"rssMB":322,"heapUsedMB":171}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 3.17 | 3.04 | 3.41 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 110.63 | 110.63 | 110.63 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 2.98 | 2.74 | 3.95 | 5 | 0 |
| paginated-list-then-slice-50 | 1.65 | 1.54 | 1.67 | 5 | 0 |
| list-orderBy-then-slice-50 | 2.44 | 2.22 | 3.74 | 5 | 0 |
| date-range-1-month | 0.13 | 0.11 | 0.14 | 5 | 0 |
| date-range-full | 2.41 | 2.33 | 3.27 | 5 | 0 |
| account-filter-listByAccount | 0.49 | 0.48 | 0.54 | 5 | 0 |
| category-filter-where-categoryId | 0.20 | 0.18 | 1.05 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 1.80 | 1.79 | 1.81 | 5 | 0 |
| apply+reverse-1k-loop | 0.13 | 0.13 | 0.15 | 5 | 0 |
| monthly-income-expense-flowTotals | 0.13 | 0.12 | 0.16 | 5 | 0 |
| monthlyIncomeExpense-24mo | 0.94 | 0.90 | 1.01 | 5 | 0 |
| category-spending-categoryTotals | 0.16 | 0.15 | 0.16 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.03 | 0.02 | 0.04 | 5 | 0 |
| events-rebuildEvents | 46.37 | 44.14 | 54.22 | 3 | 0 |
| events-collectEventDrafts | 3.50 | 3.24 | 3.59 | 5 | 0 |
| events-scanEventsDrift | 6.51 | 5.99 | 9.71 | 5 | 0 |
| v2-export | 4.82 | 4.82 | 4.82 | 1 | 0 |
| v2-parse-validate | 4.16 | 3.98 | 7.69 | 5 | 0 |
| v2-atomic-restore | 183.79 | 183.79 | 183.79 | 1 | 0 |
| integrity-scanAmounts | 5.23 | 5.11 | 5.46 | 3 | 0 |
| integrity-scanOrphans | 53.17 | 53.17 | 53.17 | 1 | 0 |
| integrity-runIntegrityCheck | 71.18 | 71.18 | 71.18 | 1 | 0 |

### 10000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":10000,"accounts":7,"events":11075,"recurringPayments":50,"recurringOccurrences":1200,"investments":20,"investmentOccurrences":240,"emiInstallments":60,"loanInstallments":120,"splitAllocations":485,"people":2,"backupFileBytes":3919078,"backupFileKB":3827,"bytesPerTx":392,"rssMB":715,"heapUsedMB":284}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 2.35 | 2.25 | 2.59 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 967.84 | 967.84 | 967.84 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 29.61 | 29.09 | 30.77 | 5 | 0 |
| paginated-list-then-slice-50 | 16.88 | 16.26 | 19.72 | 5 | 0 |
| list-orderBy-then-slice-50 | 29.87 | 29.15 | 30.83 | 5 | 0 |
| date-range-1-month | 1.08 | 1.03 | 1.15 | 5 | 0 |
| date-range-full | 29.89 | 29.87 | 30.45 | 5 | 0 |
| account-filter-listByAccount | 5.72 | 5.61 | 7.12 | 5 | 0 |
| category-filter-where-categoryId | 1.98 | 1.91 | 3.30 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 19.83 | 19.69 | 22.68 | 5 | 0 |
| apply+reverse-1k-loop | 0.12 | 0.11 | 0.15 | 5 | 0 |
| monthly-income-expense-flowTotals | 1.27 | 0.87 | 1.28 | 5 | 0 |
| monthlyIncomeExpense-24mo | 8.44 | 7.08 | 11.58 | 5 | 0 |
| category-spending-categoryTotals | 1.01 | 0.99 | 1.03 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.02 | 0.02 | 0.03 | 5 | 0 |
| events-rebuildEvents | 444.10 | 442.02 | 445.10 | 3 | 0 |
| events-collectEventDrafts | 30.32 | 27.38 | 30.47 | 5 | 0 |
| events-scanEventsDrift | 63.12 | 61.08 | 64.64 | 5 | 0 |
| v2-export | 37.29 | 37.29 | 37.29 | 1 | 0 |
| v2-parse-validate | 38.33 | 37.75 | 40.45 | 5 | 0 |
| v2-atomic-restore | 2069.24 | 2069.24 | 2069.24 | 1 | 0 |
| integrity-scanAmounts | 55.20 | 54.74 | 56.71 | 3 | 0 |
| integrity-scanOrphans | 852.57 | 852.57 | 852.57 | 1 | 0 |
| integrity-runIntegrityCheck | 1088.14 | 1088.14 | 1088.14 | 1 | 0 |

### 50000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":50000,"accounts":7,"events":55355,"recurringPayments":250,"recurringOccurrences":6000,"investments":100,"investmentOccurrences":1200,"emiInstallments":300,"loanInstallments":600,"splitAllocations":2353,"people":2,"backupFileBytes":19613073,"backupFileKB":19153,"bytesPerTx":392,"rssMB":2773,"heapUsedMB":1270}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 2.36 | 2.31 | 5.75 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 6457.58 | 6457.58 | 6457.58 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 194.67 | 191.25 | 197.21 | 5 | 0 |
| paginated-list-then-slice-50 | 99.90 | 91.14 | 111.47 | 5 | 0 |
| list-orderBy-then-slice-50 | 186.31 | 183.85 | 187.48 | 5 | 0 |
| date-range-1-month | 6.61 | 6.40 | 8.07 | 5 | 0 |
| date-range-full | 193.49 | 193.46 | 194.26 | 5 | 0 |
| account-filter-listByAccount | 37.11 | 35.96 | 38.05 | 5 | 0 |
| category-filter-where-categoryId | 11.85 | 11.19 | 13.90 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 105.76 | 103.87 | 106.22 | 5 | 0 |
| apply+reverse-1k-loop | 0.12 | 0.12 | 0.15 | 5 | 0 |
| monthly-income-expense-flowTotals | 4.10 | 3.84 | 4.60 | 5 | 0 |
| monthlyIncomeExpense-24mo | 32.42 | 32.38 | 32.88 | 5 | 0 |
| category-spending-categoryTotals | 4.72 | 4.45 | 5.16 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.02 | 0.02 | 0.03 | 5 | 0 |
| events-rebuildEvents | 3816.35 | 3684.14 | 3860.91 | 3 | 0 |
| events-collectEventDrafts | 155.04 | 152.84 | 165.56 | 5 | 0 |
| events-scanEventsDrift | 343.56 | 340.22 | 395.90 | 5 | 0 |
| v2-export | 199.47 | 199.47 | 199.47 | 1 | 0 |
| v2-parse-validate | 180.96 | 178.23 | 186.09 | 5 | 0 |
| v2-atomic-restore | 26220.83 | 26220.83 | 26220.83 | 1 | 0 |
| integrity-scanAmounts | 289.76 | 289.07 | 291.78 | 3 | 0 |
| integrity-scanOrphans | 18930.34 | 18930.34 | 18930.34 | 1 | 0 |
| integrity-runIntegrityCheck | 20425.86 | 20425.86 | 20425.86 | 1 | 0 |

### 100000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":100000,"accounts":7,"events":110800,"recurringPayments":500,"recurringOccurrences":12000,"investments":200,"investmentOccurrences":2400,"emiInstallments":600,"loanInstallments":1200,"splitAllocations":4656,"people":2,"backupFileBytes":39241814,"backupFileKB":38322,"bytesPerTx":392,"rssMB":3028,"heapUsedMB":1191}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 2.33 | 2.27 | 2.64 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 16946.53 | 16946.53 | 16946.53 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 429.01 | 426.67 | 431.40 | 5 | 0 |
| paginated-list-then-slice-50 | 194.49 | 194.06 | 195.13 | 5 | 0 |
| list-orderBy-then-slice-50 | 414.90 | 414.14 | 416.90 | 5 | 0 |
| date-range-1-month | 18.13 | 15.83 | 18.49 | 5 | 0 |
| date-range-full | 434.64 | 433.74 | 437.86 | 5 | 0 |
| account-filter-listByAccount | 77.69 | 75.45 | 78.53 | 5 | 0 |
| category-filter-where-categoryId | 27.48 | 25.62 | 27.59 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 214.68 | 212.20 | 226.73 | 5 | 0 |
| apply+reverse-1k-loop | 0.13 | 0.12 | 0.16 | 5 | 0 |
| monthly-income-expense-flowTotals | 7.71 | 7.65 | 7.87 | 5 | 0 |
| monthlyIncomeExpense-24mo | 73.49 | 73.31 | 74.02 | 5 | 0 |
| category-spending-categoryTotals | 9.59 | 9.50 | 14.60 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.02 | 0.02 | 0.03 | 5 | 0 |
| events-rebuildEvents | 10188.86 | 10154.42 | 10485.23 | 3 | 0 |
| events-collectEventDrafts | 306.84 | 306.27 | 311.57 | 5 | 0 |
| events-scanEventsDrift | 739.04 | 716.00 | 855.27 | 5 | 0 |
| v2-export | 379.38 | 379.38 | 379.38 | 1 | 0 |
| v2-parse-validate | 368.47 | 365.59 | 370.05 | 5 | 0 |
| v2-atomic-restore | 105294.08 | 105294.08 | 105294.08 | 1 | 0 |
| integrity-scanAmounts | 599.74 | 596.31 | 599.96 | 3 | 0 |
| integrity-scanOrphans | 82044.92 | 82044.92 | 82044.92 | 1 | 0 |
| integrity-runIntegrityCheck | 87317.35 | 87317.35 | 87317.35 | 1 | 0 |
