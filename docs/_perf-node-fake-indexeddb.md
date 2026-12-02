### 1000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":1000,"accounts":7,"events":1237,"recurringPayments":10,"recurringOccurrences":240,"investments":5,"investmentOccurrences":60,"emiInstallments":24,"loanInstallments":60,"splitAllocations":57,"people":2,"backupFileBytes":447958,"backupFileKB":437,"bytesPerTx":448,"rssMB":297,"heapUsedMB":123}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 3.23 | 3.16 | 3.33 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 113.45 | 113.45 | 113.45 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 3.10 | 2.75 | 4.13 | 5 | 0 |
| paginated-list-then-slice-50 | 1.77 | 1.67 | 2.13 | 5 | 0 |
| list-orderBy-then-slice-50 | 2.60 | 2.38 | 3.97 | 5 | 0 |
| date-range-1-month | 0.14 | 0.12 | 0.15 | 5 | 0 |
| date-range-full | 2.56 | 2.53 | 3.60 | 5 | 0 |
| account-filter-listByAccount | 0.53 | 0.51 | 0.54 | 5 | 0 |
| category-filter-where-categoryId | 0.24 | 0.20 | 0.94 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 1.80 | 1.77 | 2.02 | 5 | 0 |
| apply+reverse-1k-loop | 0.13 | 0.12 | 0.15 | 5 | 0 |
| monthly-income-expense-flowTotals | 0.13 | 0.12 | 0.16 | 5 | 0 |
| monthlyIncomeExpense-24mo | 0.93 | 0.92 | 0.95 | 5 | 0 |
| category-spending-categoryTotals | 0.15 | 0.14 | 0.16 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.03 | 0.03 | 0.04 | 5 | 0 |
| events-rebuildEvents | 50.03 | 47.29 | 56.34 | 3 | 0 |
| events-collectEventDrafts | 3.51 | 3.24 | 3.87 | 5 | 0 |
| events-scanEventsDrift | 6.87 | 6.59 | 10.34 | 5 | 0 |
| v2-export | 5.15 | 5.15 | 5.15 | 1 | 0 |
| v2-parse-validate | 4.66 | 4.09 | 8.34 | 5 | 0 |
| v2-atomic-restore | 145.37 | 145.37 | 145.37 | 1 | 0 |
| integrity-scanAmounts | 5.13 | 5.12 | 6.04 | 3 | 0 |
| integrity-scanOrphans | 6.86 | 6.86 | 6.86 | 1 | 0 |
| integrity-runIntegrityCheck | 31.88 | 31.88 | 31.88 | 1 | 0 |

### 10000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":10000,"accounts":7,"events":11075,"recurringPayments":50,"recurringOccurrences":1200,"investments":20,"investmentOccurrences":240,"emiInstallments":60,"loanInstallments":120,"splitAllocations":485,"people":2,"backupFileBytes":3919078,"backupFileKB":3827,"bytesPerTx":392,"rssMB":658,"heapUsedMB":360}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 2.83 | 2.58 | 5.29 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 997.73 | 997.73 | 997.73 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 31.21 | 30.54 | 32.95 | 5 | 0 |
| paginated-list-then-slice-50 | 16.51 | 16.26 | 19.42 | 5 | 0 |
| list-orderBy-then-slice-50 | 30.19 | 29.90 | 30.36 | 5 | 0 |
| date-range-1-month | 1.10 | 1.10 | 1.14 | 5 | 0 |
| date-range-full | 31.09 | 30.50 | 31.50 | 5 | 0 |
| account-filter-listByAccount | 5.72 | 5.47 | 6.80 | 5 | 0 |
| category-filter-where-categoryId | 1.94 | 1.92 | 2.08 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 19.81 | 19.42 | 23.33 | 5 | 0 |
| apply+reverse-1k-loop | 0.11 | 0.11 | 0.14 | 5 | 0 |
| monthly-income-expense-flowTotals | 1.05 | 0.78 | 1.64 | 5 | 0 |
| monthlyIncomeExpense-24mo | 6.23 | 6.16 | 6.44 | 5 | 0 |
| category-spending-categoryTotals | 1.01 | 0.97 | 1.03 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.03 | 0.03 | 0.05 | 5 | 0 |
| events-rebuildEvents | 467.21 | 446.88 | 482.31 | 3 | 0 |
| events-collectEventDrafts | 30.26 | 27.89 | 30.72 | 5 | 0 |
| events-scanEventsDrift | 63.61 | 62.96 | 66.37 | 5 | 0 |
| v2-export | 36.90 | 36.90 | 36.90 | 1 | 0 |
| v2-parse-validate | 38.77 | 37.31 | 40.33 | 5 | 0 |
| v2-atomic-restore | 1296.28 | 1296.28 | 1296.28 | 1 | 0 |
| integrity-scanAmounts | 58.37 | 55.96 | 64.21 | 3 | 0 |
| integrity-scanOrphans | 91.99 | 91.99 | 91.99 | 1 | 0 |
| integrity-runIntegrityCheck | 309.92 | 309.92 | 309.92 | 1 | 0 |

### 50000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":50000,"accounts":7,"events":55355,"recurringPayments":250,"recurringOccurrences":6000,"investments":100,"investmentOccurrences":1200,"emiInstallments":300,"loanInstallments":600,"splitAllocations":2353,"people":2,"backupFileBytes":19613073,"backupFileKB":19153,"bytesPerTx":392,"rssMB":1680,"heapUsedMB":671}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 2.36 | 2.31 | 2.67 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 6597.20 | 6597.20 | 6597.20 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 208.41 | 204.57 | 212.50 | 5 | 0 |
| paginated-list-then-slice-50 | 98.01 | 92.40 | 98.59 | 5 | 0 |
| list-orderBy-then-slice-50 | 191.50 | 188.07 | 192.24 | 5 | 0 |
| date-range-1-month | 6.71 | 6.58 | 9.19 | 5 | 0 |
| date-range-full | 197.21 | 196.60 | 199.36 | 5 | 0 |
| account-filter-listByAccount | 37.04 | 36.91 | 39.14 | 5 | 0 |
| category-filter-where-categoryId | 11.79 | 11.72 | 14.08 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 105.28 | 104.30 | 108.03 | 5 | 0 |
| apply+reverse-1k-loop | 0.11 | 0.10 | 0.14 | 5 | 0 |
| monthly-income-expense-flowTotals | 4.33 | 3.79 | 11.13 | 5 | 0 |
| monthlyIncomeExpense-24mo | 33.10 | 32.45 | 33.38 | 5 | 0 |
| category-spending-categoryTotals | 4.74 | 4.61 | 5.25 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.03 | 0.02 | 0.06 | 5 | 0 |
| events-rebuildEvents | 3805.03 | 3794.29 | 3822.32 | 3 | 0 |
| events-collectEventDrafts | 155.03 | 152.86 | 177.05 | 5 | 0 |
| events-scanEventsDrift | 337.82 | 334.16 | 350.76 | 5 | 0 |
| v2-export | 192.99 | 192.99 | 192.99 | 1 | 0 |
| v2-parse-validate | 180.20 | 177.61 | 186.85 | 5 | 0 |
| v2-atomic-restore | 8996.68 | 8996.68 | 8996.68 | 1 | 0 |
| integrity-scanAmounts | 288.94 | 287.24 | 290.37 | 3 | 0 |
| integrity-scanOrphans | 1190.63 | 1190.63 | 1190.63 | 1 | 0 |
| integrity-runIntegrityCheck | 2412.10 | 2412.10 | 2412.10 | 1 | 0 |

### 100000 transactions (fake-indexeddb, simulated; NOT actual browser)

extra: {"txCount":100000,"accounts":7,"events":110800,"recurringPayments":500,"recurringOccurrences":12000,"investments":200,"investmentOccurrences":2400,"emiInstallments":600,"loanInstallments":1200,"splitAllocations":4656,"people":2,"backupFileBytes":39241814,"backupFileKB":38322,"bytesPerTx":392,"rssMB":2908,"heapUsedMB":1635}

| op | medianMs | minMs | maxMs | reps | incomplete |
|---|---|---|---|---|---|
| database-init | 2.47 | 2.43 | 2.61 | 3 | 0 |
| bulk-insert-populate-applyParsedBackup | 15882.77 | 15882.77 | 15882.77 | 1 | 0 |
| paginated-first-page-50-listByDateRange+slice | 438.18 | 430.59 | 516.33 | 5 | 0 |
| paginated-list-then-slice-50 | 195.55 | 192.14 | 203.81 | 5 | 0 |
| list-orderBy-then-slice-50 | 414.19 | 411.41 | 423.62 | 5 | 0 |
| date-range-1-month | 17.29 | 15.17 | 18.37 | 5 | 0 |
| date-range-full | 432.95 | 427.73 | 439.00 | 5 | 0 |
| account-filter-listByAccount | 75.26 | 75.07 | 77.41 | 5 | 0 |
| category-filter-where-categoryId | 27.45 | 25.74 | 27.55 | 5 | 0 |
| balance-reconstruction-recalculateBalances | 215.76 | 212.51 | 219.00 | 5 | 0 |
| apply+reverse-1k-loop | 0.13 | 0.11 | 0.15 | 5 | 0 |
| monthly-income-expense-flowTotals | 7.81 | 7.76 | 7.84 | 5 | 0 |
| monthlyIncomeExpense-24mo | 71.82 | 71.35 | 72.18 | 5 | 0 |
| category-spending-categoryTotals | 9.68 | 9.60 | 9.77 | 5 | 0 |
| net-worth-netWorthBreakdown | 0.03 | 0.02 | 0.04 | 5 | 0 |
| events-rebuildEvents | 10328.62 | 10277.13 | 10390.47 | 3 | 0 |
| events-collectEventDrafts | 311.24 | 310.15 | 313.34 | 5 | 0 |
| events-scanEventsDrift | 716.09 | 701.63 | 829.59 | 5 | 0 |
| v2-export | 378.95 | 378.95 | 378.95 | 1 | 0 |
| v2-parse-validate | 373.24 | 369.13 | 385.12 | 5 | 0 |
| v2-atomic-restore | 23523.10 | 23523.10 | 23523.10 | 1 | 0 |
| integrity-scanAmounts | 596.96 | 591.69 | 753.97 | 3 | 0 |
| integrity-scanOrphans | 4370.13 | 4370.13 | 4370.13 | 1 | 0 |
| integrity-runIntegrityCheck | 6808.87 | 6808.87 | 6808.87 | 1 | 0 |
