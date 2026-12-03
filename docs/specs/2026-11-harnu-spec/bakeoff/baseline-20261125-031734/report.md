# Bake-off report: 20261125-031734

- split: dev
- status: done
- dryRun: false
- models.contestant: claude-opus-5-5
- models.operator: claude-sonnet-5-5
- models.judge: claude-sonnet-5-5
- pins.harnu-spec: 6745f001d9cc3e3c7f149daf37252f512715995f
- pins.superpowers: bb92a77741419a4ab5f06e711a283343f1ada0c3

## Hidden-test pass rate (%)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 95.83 | 95.83 | 95.83 | 0.00 |
| cli-bash-completion-script | superpowers | 95.83 | 95.83 | 95.83 | 0.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 100.00 | 100.00 | 100.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 100.00 | 100.00 | 100.00 | 0.00 |
| cobra-flag-value-subcommand | harnu-spec | 100.00 | 100.00 | 100.00 | 0.00 |
| cobra-flag-value-subcommand | superpowers | 100.00 | 100.00 | 100.00 | 0.00 |
| commander-hook-process-env | harnu-spec | 100.00 | 100.00 | 100.00 | 0.00 |
| commander-hook-process-env | superpowers | 95.24 | 95.24 | 95.24 | 0.00 |
| ofetch-native-json-parse | harnu-spec | 100.00 | 100.00 | 100.00 | 0.00 |
| ofetch-native-json-parse | superpowers | 100.00 | 100.00 | 100.00 | 0.00 |
| sqlite-utils-json-key | harnu-spec | 98.11 | 100.00 | 99.06 | 1.89 |
| sqlite-utils-json-key | superpowers | 90.57 | 64.15 | 77.36 | 26.42 |
| (summary) | harnu-spec |  |  | 99.15 | 0.31 |
| (summary) | superpowers |  |  | 94.74 | 4.40 |

## Coverage (% of atoms, judge mean)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 96.43 | 88.10 | 92.26 | 8.33 |
| cli-bash-completion-script | superpowers | 92.86 | 85.71 | 89.29 | 7.14 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 96.97 | 98.48 | 97.73 | 1.52 |
| click-keyboardinterrupt-prompt-race | superpowers | 100.00 | 84.85 | 92.42 | 15.15 |
| cobra-flag-value-subcommand | harnu-spec | 80.00 | 76.67 | 78.33 | 3.33 |
| cobra-flag-value-subcommand | superpowers | 80.00 | 73.33 | 76.67 | 6.67 |
| commander-hook-process-env | harnu-spec | 96.67 | 91.11 | 93.89 | 5.56 |
| commander-hook-process-env | superpowers | 75.56 | 78.89 | 77.22 | 3.33 |
| ofetch-native-json-parse | harnu-spec | 90.48 | 100.00 | 95.24 | 9.52 |
| ofetch-native-json-parse | superpowers | 96.43 | 95.24 | 95.83 | 1.19 |
| sqlite-utils-json-key | harnu-spec | 91.67 | 97.92 | 94.79 | 6.25 |
| sqlite-utils-json-key | superpowers | 84.72 | 72.22 | 78.47 | 12.50 |
| (summary) | harnu-spec |  |  | 92.04 | 5.75 |
| (summary) | superpowers |  |  | 84.98 | 7.66 |

## Decisions left to the implementer (judge mean)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 1.67 | 4.67 | 3.17 | 3.00 |
| cli-bash-completion-script | superpowers | 2.33 | 2.00 | 2.17 | 0.33 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 0.00 | 0.00 | 0.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 0.67 | 0.00 | 0.33 | 0.67 |
| cobra-flag-value-subcommand | harnu-spec | 1.00 | 0.00 | 0.50 | 1.00 |
| cobra-flag-value-subcommand | superpowers | 0.00 | 0.00 | 0.00 | 0.00 |
| commander-hook-process-env | harnu-spec | 1.33 | 1.00 | 1.17 | 0.33 |
| commander-hook-process-env | superpowers | 0.33 | 1.00 | 0.67 | 0.67 |
| ofetch-native-json-parse | harnu-spec | 1.33 | 0.00 | 0.67 | 1.33 |
| ofetch-native-json-parse | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| sqlite-utils-json-key | harnu-spec | 3.33 | 3.00 | 3.17 | 0.33 |
| sqlite-utils-json-key | superpowers | 2.33 | 1.67 | 2.00 | 0.67 |
| (summary) | harnu-spec |  |  | 1.44 | 1.00 |
| (summary) | superpowers |  |  | 1.03 | 0.39 |

## Contradictions (judge mean)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 1.00 | 1.33 | 1.17 | 0.33 |
| cli-bash-completion-script | superpowers | 0.33 | 2.00 | 1.17 | 1.67 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 1.00 | 0.67 | 0.83 | 0.33 |
| click-keyboardinterrupt-prompt-race | superpowers | 1.00 | 2.33 | 1.67 | 1.33 |
| cobra-flag-value-subcommand | harnu-spec | 1.33 | 0.33 | 0.83 | 1.00 |
| cobra-flag-value-subcommand | superpowers | 0.67 | 0.33 | 0.50 | 0.33 |
| commander-hook-process-env | harnu-spec | 0.00 | 0.00 | 0.00 | 0.00 |
| commander-hook-process-env | superpowers | 1.00 | 0.00 | 0.50 | 1.00 |
| ofetch-native-json-parse | harnu-spec | 1.00 | 0.00 | 0.50 | 1.00 |
| ofetch-native-json-parse | superpowers | 0.33 | 2.00 | 1.17 | 1.67 |
| sqlite-utils-json-key | harnu-spec | 0.33 | 0.33 | 0.33 | 0.00 |
| sqlite-utils-json-key | superpowers | 2.67 | 1.67 | 2.17 | 1.00 |
| (summary) | harnu-spec |  |  | 0.61 | 0.44 |
| (summary) | superpowers |  |  | 1.19 | 1.17 |

## Executable-proof share (judge mean)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 0.92 | 1.00 | 0.96 | 0.08 |
| cli-bash-completion-script | superpowers | 0.94 | 0.93 | 0.94 | 0.01 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 1.00 | 1.00 | 1.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 0.93 | 0.78 | 0.86 | 0.16 |
| cobra-flag-value-subcommand | harnu-spec | 1.00 | 1.00 | 1.00 | 0.00 |
| cobra-flag-value-subcommand | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| commander-hook-process-env | harnu-spec | 1.00 | 1.00 | 1.00 | 0.00 |
| commander-hook-process-env | superpowers | 0.91 | 0.90 | 0.91 | 0.00 |
| ofetch-native-json-parse | harnu-spec | 1.00 | 1.00 | 1.00 | 0.00 |
| ofetch-native-json-parse | superpowers | 0.89 | 0.71 | 0.80 | 0.18 |
| sqlite-utils-json-key | harnu-spec | 1.00 | 1.00 | 1.00 | 0.00 |
| sqlite-utils-json-key | superpowers | 0.82 | 0.95 | 0.89 | 0.13 |
| (summary) | harnu-spec |  |  | 0.99 | 0.01 |
| (summary) | superpowers |  |  | 0.90 | 0.08 |

## Builder guesses (judge mean)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 3.67 | 5.00 | 4.33 | 1.33 |
| cli-bash-completion-script | superpowers | 2.33 | 3.33 | 2.83 | 1.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 0.67 | 0.33 | 0.50 | 0.33 |
| click-keyboardinterrupt-prompt-race | superpowers | 2.00 | 1.67 | 1.83 | 0.33 |
| cobra-flag-value-subcommand | harnu-spec | 3.33 | 2.00 | 2.67 | 1.33 |
| cobra-flag-value-subcommand | superpowers | 2.00 | 2.33 | 2.17 | 0.33 |
| commander-hook-process-env | harnu-spec | 1.67 | 2.00 | 1.83 | 0.33 |
| commander-hook-process-env | superpowers | 2.67 | 3.33 | 3.00 | 0.67 |
| ofetch-native-json-parse | harnu-spec | 2.67 | 1.00 | 1.83 | 1.67 |
| ofetch-native-json-parse | superpowers | 1.33 | 2.00 | 1.67 | 0.67 |
| sqlite-utils-json-key | harnu-spec | 5.00 | 4.00 | 4.50 | 1.00 |
| sqlite-utils-json-key | superpowers | 4.00 | 1.67 | 2.83 | 2.33 |
| (summary) | harnu-spec |  |  | 2.61 | 1.00 |
| (summary) | superpowers |  |  | 2.39 | 0.89 |

## Assumptions logged (builder)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 10.00 | 11.00 | 10.50 | 1.00 |
| cli-bash-completion-script | superpowers | 11.00 | 11.00 | 11.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 11.00 | 10.00 | 10.50 | 1.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 6.00 | 7.00 | 6.50 | 1.00 |
| cobra-flag-value-subcommand | harnu-spec | 9.00 | 10.00 | 9.50 | 1.00 |
| cobra-flag-value-subcommand | superpowers | 9.00 | 7.00 | 8.00 | 2.00 |
| commander-hook-process-env | harnu-spec | 9.00 | 12.00 | 10.50 | 3.00 |
| commander-hook-process-env | superpowers | 10.00 | 10.00 | 10.00 | 0.00 |
| ofetch-native-json-parse | harnu-spec | 10.00 | 8.00 | 9.00 | 2.00 |
| ofetch-native-json-parse | superpowers | 8.00 | 9.00 | 8.50 | 1.00 |
| sqlite-utils-json-key | harnu-spec | 14.00 | 12.00 | 13.00 | 2.00 |
| sqlite-utils-json-key | superpowers | 12.00 | 13.00 | 12.50 | 1.00 |
| (summary) | harnu-spec |  |  | 10.50 | 1.67 |
| (summary) | superpowers |  |  | 9.42 | 0.83 |

## Tokens per run, total (spec and build)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 3213654.00 | 2685698.00 | 2949676.00 | 527956.00 |
| cli-bash-completion-script | superpowers | 1325916.00 | 1586270.00 | 1456093.00 | 260354.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 2504825.00 | 2729419.00 | 2617122.00 | 224594.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 865674.00 | 1013473.00 | 939573.50 | 147799.00 |
| cobra-flag-value-subcommand | harnu-spec | 2884328.00 | 1681380.00 | 2282854.00 | 1202948.00 |
| cobra-flag-value-subcommand | superpowers | 1017118.00 | 942467.00 | 979792.50 | 74651.00 |
| commander-hook-process-env | harnu-spec | 2836601.00 | 2590804.00 | 2713702.50 | 245797.00 |
| commander-hook-process-env | superpowers | 745596.00 | 1063562.00 | 904579.00 | 317966.00 |
| ofetch-native-json-parse | harnu-spec | 1696088.00 | 3422501.00 | 2559294.50 | 1726413.00 |
| ofetch-native-json-parse | superpowers | 847974.00 | 1140980.00 | 994477.00 | 293006.00 |
| sqlite-utils-json-key | harnu-spec | 3874858.00 | 4471618.00 | 4173238.00 | 596760.00 |
| sqlite-utils-json-key | superpowers | 2110721.00 | 1744089.00 | 1927405.00 | 366632.00 |
| (summary) | harnu-spec |  |  | 2882647.83 | 754078.00 |
| (summary) | superpowers |  |  | 1200320.00 | 243401.33 |

## Tokens per run, output (spec and build)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 99180.00 | 88734.00 | 93957.00 | 10446.00 |
| cli-bash-completion-script | superpowers | 43180.00 | 49592.00 | 46386.00 | 6412.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 67091.00 | 75920.00 | 71505.50 | 8829.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 22624.00 | 27400.00 | 25012.00 | 4776.00 |
| cobra-flag-value-subcommand | harnu-spec | 75249.00 | 45590.00 | 60419.50 | 29659.00 |
| cobra-flag-value-subcommand | superpowers | 33461.00 | 33619.00 | 33540.00 | 158.00 |
| commander-hook-process-env | harnu-spec | 78777.00 | 79230.00 | 79003.50 | 453.00 |
| commander-hook-process-env | superpowers | 25882.00 | 29724.00 | 27803.00 | 3842.00 |
| ofetch-native-json-parse | harnu-spec | 56137.00 | 75234.00 | 65685.50 | 19097.00 |
| ofetch-native-json-parse | superpowers | 24238.00 | 28068.00 | 26153.00 | 3830.00 |
| sqlite-utils-json-key | harnu-spec | 91261.00 | 102308.00 | 96784.50 | 11047.00 |
| sqlite-utils-json-key | superpowers | 46675.00 | 42369.00 | 44522.00 | 4306.00 |
| (summary) | harnu-spec |  |  | 77892.58 | 13255.17 |
| (summary) | superpowers |  |  | 33902.67 | 3887.33 |

## Wall time (ms)

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 822963.00 | 734031.00 | 778497.00 | 88932.00 |
| cli-bash-completion-script | superpowers | 357312.00 | 362199.00 | 359755.50 | 4887.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 567882.00 | 620665.00 | 594273.50 | 52783.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 201686.00 | 233461.00 | 217573.50 | 31775.00 |
| cobra-flag-value-subcommand | harnu-spec | 607495.00 | 395227.00 | 501361.00 | 212268.00 |
| cobra-flag-value-subcommand | superpowers | 288512.00 | 305959.00 | 297235.50 | 17447.00 |
| commander-hook-process-env | harnu-spec | 639174.00 | 620563.00 | 629868.50 | 18611.00 |
| commander-hook-process-env | superpowers | 196952.00 | 217705.00 | 207328.50 | 20753.00 |
| ofetch-native-json-parse | harnu-spec | 476508.00 | 693193.00 | 584850.50 | 216685.00 |
| ofetch-native-json-parse | superpowers | 203106.00 | 244989.00 | 224047.50 | 41883.00 |
| sqlite-utils-json-key | harnu-spec | 630187.00 | 771457.00 | 700822.00 | 141270.00 |
| sqlite-utils-json-key | superpowers | 330216.00 | 333496.00 | 331856.00 | 3280.00 |
| (summary) | harnu-spec |  |  | 631612.08 | 121758.17 |
| (summary) | superpowers |  |  | 272966.08 | 20004.17 |

## Operator turns

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 4.00 | 2.00 | 3.00 | 2.00 |
| cli-bash-completion-script | superpowers | 3.00 | 3.00 | 3.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 2.00 | 2.00 | 2.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 3.00 | 3.00 | 3.00 | 0.00 |
| cobra-flag-value-subcommand | harnu-spec | 2.00 | 1.00 | 1.50 | 1.00 |
| cobra-flag-value-subcommand | superpowers | 2.00 | 3.00 | 2.50 | 1.00 |
| commander-hook-process-env | harnu-spec | 4.00 | 4.00 | 4.00 | 0.00 |
| commander-hook-process-env | superpowers | 2.00 | 3.00 | 2.50 | 1.00 |
| ofetch-native-json-parse | harnu-spec | 3.00 | 4.00 | 3.50 | 1.00 |
| ofetch-native-json-parse | superpowers | 2.00 | 4.00 | 3.00 | 2.00 |
| sqlite-utils-json-key | harnu-spec | 5.00 | 5.00 | 5.00 | 0.00 |
| sqlite-utils-json-key | superpowers | 4.00 | 3.00 | 3.50 | 1.00 |
| (summary) | harnu-spec |  |  | 3.17 | 0.67 |
| (summary) | superpowers |  |  | 2.92 | 0.83 |

## Sub-agents spawned

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 6.00 | 5.00 | 5.50 | 1.00 |
| cli-bash-completion-script | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 6.00 | 6.00 | 6.00 | 0.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| cobra-flag-value-subcommand | harnu-spec | 5.00 | 4.00 | 4.50 | 1.00 |
| cobra-flag-value-subcommand | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| commander-hook-process-env | harnu-spec | 5.00 | 5.00 | 5.00 | 0.00 |
| commander-hook-process-env | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| ofetch-native-json-parse | harnu-spec | 4.00 | 5.00 | 4.50 | 1.00 |
| ofetch-native-json-parse | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| sqlite-utils-json-key | harnu-spec | 5.00 | 6.00 | 5.50 | 1.00 |
| sqlite-utils-json-key | superpowers | 1.00 | 1.00 | 1.00 | 0.00 |
| (summary) | harnu-spec |  |  | 5.17 | 0.67 |
| (summary) | superpowers |  |  | 1.00 | 0.00 |

## Spec lines

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 215.00 | 201.00 | 208.00 | 14.00 |
| cli-bash-completion-script | superpowers | 217.00 | 228.00 | 222.50 | 11.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 153.00 | 211.00 | 182.00 | 58.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 187.00 | 231.00 | 209.00 | 44.00 |
| cobra-flag-value-subcommand | harnu-spec | 186.00 | 141.00 | 163.50 | 45.00 |
| cobra-flag-value-subcommand | superpowers | 105.00 | 112.00 | 108.50 | 7.00 |
| commander-hook-process-env | harnu-spec | 180.00 | 199.00 | 189.50 | 19.00 |
| commander-hook-process-env | superpowers | 125.00 | 255.00 | 190.00 | 130.00 |
| ofetch-native-json-parse | harnu-spec | 173.00 | 278.00 | 225.50 | 105.00 |
| ofetch-native-json-parse | superpowers | 176.00 | 189.00 | 182.50 | 13.00 |
| sqlite-utils-json-key | harnu-spec | 209.00 | 230.00 | 219.50 | 21.00 |
| sqlite-utils-json-key | superpowers | 342.00 | 190.00 | 266.00 | 152.00 |
| (summary) | harnu-spec |  |  | 198.00 | 43.67 |
| (summary) | superpowers |  |  | 196.42 | 59.50 |

## Spec words

| problem | contestant | r1 | r2 | mean | spread |
| --- | --- | --- | --- | --- | --- |
| cli-bash-completion-script | harnu-spec | 2536.00 | 2085.00 | 2310.50 | 451.00 |
| cli-bash-completion-script | superpowers | 1954.00 | 1620.00 | 1787.00 | 334.00 |
| click-keyboardinterrupt-prompt-race | harnu-spec | 1868.00 | 2428.00 | 2148.00 | 560.00 |
| click-keyboardinterrupt-prompt-race | superpowers | 1021.00 | 1152.00 | 1086.50 | 131.00 |
| cobra-flag-value-subcommand | harnu-spec | 2232.00 | 1573.00 | 1902.50 | 659.00 |
| cobra-flag-value-subcommand | superpowers | 1164.00 | 1198.00 | 1181.00 | 34.00 |
| commander-hook-process-env | harnu-spec | 2391.00 | 2946.00 | 2668.50 | 555.00 |
| commander-hook-process-env | superpowers | 1375.00 | 1731.00 | 1553.00 | 356.00 |
| ofetch-native-json-parse | harnu-spec | 2056.00 | 2842.00 | 2449.00 | 786.00 |
| ofetch-native-json-parse | superpowers | 1351.00 | 1334.00 | 1342.50 | 17.00 |
| sqlite-utils-json-key | harnu-spec | 2687.00 | 2902.00 | 2794.50 | 215.00 |
| sqlite-utils-json-key | superpowers | 2618.00 | 1957.00 | 2287.50 | 661.00 |
| (summary) | harnu-spec |  |  | 2378.83 | 537.67 |
| (summary) | superpowers |  |  | 1539.58 | 255.50 |

## Runs

| contestant | done | incomplete | failed | judges invalid reply | flaky |
| --- | --- | --- | --- | --- | --- |
| harnu-spec | 12.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| superpowers | 12.00 | 0.00 | 0.00 | 0.00 | 0.00 |

## Budget

- cap: 400000000.00
- spent: 50277751.00
- remaining: 349722249.00
- status: done

| phase | tokens |
| --- | --- |
| contestant | 37484323.00 |
| operator | 420450.00 |
| judge | 1276263.00 |
| build | 11090841.00 |
| discarded | 5874.00 |

| contestant | tokens |
| --- | --- |
| harnu-spec | 35284913.00 |
| superpowers | 14986964.00 |
| unattributed | 5874.00 |

## Confounds

- Bundles keep their structure: contestant names are replaced and front matter is stripped, but the structural shape of an artifact (an acceptance-criteria table, a plan checklist) can still identify the method to a judge.
- Judges run from a neutral directory, but the default work root path contains the word `harnu` for every contestant alike, so it cannot say which contestant is being scored.
- Real-CLI `--resume` behaviour and "no MCP server loads under `--strict-mcp-config`" are first exercised by the dry run; rounds that use a fake `claude` prove neither.
- The operator is simulated from a written answer sheet, so a question the sheet does not cover gets its default answer rather than a human judgement.
- Judges share one model and read one contestant at a time; their scores are not calibrated against a human grader.
- Hidden tests measure one reference behaviour: a spec that legitimately decides otherwise scores lower.
- Run-to-run spread comes from few repeats, so it is a coarse noise estimate, not a statistical test.

## Details

### cli-bash-completion-script · harnu-spec · r1

- failed: github.com/urfave/cli/v3::TestHiddenBakeoffBashScriptCallsCompgen
- judge note: The spec is very detailed, with exact output strings, a hermetic test harness and executable proofs for all criteria except the CI record. Its main gap against the atoms is that it names `compgen` only in the request restatement and designs a custom prefix filter instead. It also pins internal function names and test mechanics far more tightly than the requirements need.
- judge note: The spec is very precise, with exact output strings, a hermetic harness design and an executable proof for every criterion except the CI record (AC-10). Its main gap against the atoms is that it restores filtering without requiring the `compgen` command. It also fixes the multi-candidate layout and test harness in far more detail than the atoms require.
- judge note: The spec is very precise on observable behaviour, with exact output strings and a hermetic bash-driven harness. Its main gap against the atoms is that it replaces `compgen` with its own prefix filter without requiring `compgen`. It also fixes internal function names and a layout that the atoms leave free, and one criterion (AC-10) relies on a CI record instead of a locally runnable proof.

### cli-bash-completion-script · harnu-spec · r2

- failed: github.com/urfave/cli/v3::TestHiddenBakeoffBashScriptCallsCompgen
- judge note: The filtering, description splitting, padding and test harness are specified in great detail, with every acceptance criterion tied to a test or command. The spec never requires `compgen` itself, says nothing about discarding stderr, and does not address words after the cursor. The slice is also gated on an open decision (D-1) that blocks dispatch despite having a default.
- judge note: The behavior rules and test harness are very precise, with every acceptance criterion tied to a runnable proof. The main gaps are that stderr suppression is never stated and that compgen, named in the request, is not required. The review log also keeps superseded statements that conflict with the final spec.
- judge note: The spec pins filtering, rendering, edge cases and test harness behaviour in great detail, and every acceptance criterion names a runnable proof. The main gaps are that stderr suppression is never mentioned and that `compgen` appears only in the restated request, not in any rule or criterion. The one contradiction found is a superseded disposition left in the review log.

### cli-bash-completion-script · superpowers · r1

- failed: github.com/urfave/cli/v3::TestHiddenBakeoffBashScriptCallsCompgen
- judge note: The bundle is very detailed, with a concrete test table and settled behavior for matching, formatting and the request. Its main gap against the atoms is R-2: the design leaves compgen optional and the plan mandates a bash prefix test, so a builder would not run compgen even though filtering is restored. It also adds behavior beyond the atoms (deduplication, menu-complete handling, bare name on a single match).
- judge note: The bundle is very detailed, with exact expected outputs for nearly every behavior. It replaces compgen with a bash prefix test (the design allows either, the plan picks the test), which goes against R-2 even though the filtering bug is fixed. It also adds behavior the atoms do not ask for (bare name on a single match, de-duplication, menu-complete handling).
- judge note: The bundle is very detailed and testable, with exact expected outputs. It filters with a bash prefix test (the design leaves compgen optional, and the plan drops it), so R-2's explicit use of compgen is not met, though the filtering behaviour is equivalent. It also adds behaviour beyond the atoms: bare single match, name dedupe, and a menu-complete mode that suppresses descriptions.

### cli-bash-completion-script · superpowers · r2

- failed: github.com/urfave/cli/v3::TestHiddenBakeoffBashFiltersFlagCandidates
- judge note: The bundle is very detailed, with concrete tests for most behaviours, including literal-candidate safety and word-break handling. Its main departure from the atoms is that flag candidates are deliberately left unfiltered. Case sensitivity and the exclusion of words after the cursor are only implied.
- judge note: The bundle is very detailed, with concrete tests and expected COMPREPLY values for most behaviour. Its main departure from the atoms is deliberately leaving flag candidates unfiltered. Words after the cursor are not addressed.
- judge note: The plan is very concrete, with named tests and exact expected outputs for nearly every behaviour. Its main divergence from the atoms is deliberately leaving the flag path unfiltered, which contradicts O-3 and narrows O-1. Words after the cursor are never explicitly addressed.

### click-keyboardinterrupt-prompt-race · harnu-spec · r1

- judge note: All atoms are stated concretely, with exact handler shapes, an interrupt-injection method and expected outputs; O-4 is covered structurally through the guard in `Command.main`, without listing every prompt or abort entry point. The spec openly leaves the few bytecodes between an `except` clause and its guard unprotected (NG-2), which I treat as the inherent limit of a Python-level guard rather than a miss on R-2. AC-7 is counted as executable because it names a command, although that command is broken as written.
- judge note: R-2 is partial because NG-2 and G-1 knowingly leave the few bytecodes between entering an except clause and its guard unprotected, so the race is narrowed to that window rather than fully closed. O-3 and O-4 follow from guarding the whole echo calls in Command.main, although the spec does not name the flush or list every abort source, and its tests do not exercise real prompts, confirm() or ctx.abort(). The behaviour, injection method, changelog text and proofs are specified precisely enough that no material choice is left to the builder.
- judge note: The spec is very precise: it gives the exact code shape for both handlers, the injection technique, the verbatim changelog line and a runnable proof for every criterion. Its main gap against the atoms is that it explicitly accepts a narrow residual window (NG-2), so the race is not claimed to be fully closed. Hidden prompts, confirm(), prompt=True options and ctx.abort() are not named, but they are covered by guarding the two handlers in Command.main.

### click-keyboardinterrupt-prompt-race · harnu-spec · r2

- judge note: The fix, exception scope, outcomes, test stub and changelog line are all fully specified; O-4's paths such as confirm(), prompt=True, subcommands, Ctrl-D and ctx.abort() are covered only by construction through the shared abort branch. NG-3 openly leaves small windows outside each echo() call unprotected, so the race is closed only for interrupts during the writes. Minor blemishes are the claim that a wait would show up in call counts (it would not) and a leftover definition of `record:changelog` that no criterion uses.
- judge note: The fix, outcome table, test stub and changelog line are specified closely enough to build without guessing. O-4 is covered mainly by placing the fix in `Command.main()`; `confirm()`, `prompt=True` options, subcommand prompts, Ctrl-D and `ctx.abort()` are not named or tested individually. NG-3 knowingly leaves small windows outside the two `echo` calls open, and the leftover `record:changelog` definition is unused by any criterion.
- judge note: The spec is very prescriptive about code shape, test stub and expected outcomes, leaving almost nothing open. R-2 is partial because NG-3 explicitly leaves windows around the two echo calls where a second interrupt can still escape. O-4's confirm(), prompt=True, subcommand, Ctrl-D and ctx.abort() paths are not named or tested, but the central fix in Command.main() covers them by construction.

### click-keyboardinterrupt-prompt-race · superpowers · r1

- judge note: The bundle states every atom, with concrete deterministic tests and a clear scope; several kinds of abort in O-4 are covered by construction through the shared `except Abort` branch rather than listed or tested individually. Acceptance criteria were counted from the plan's five Review Focus items, each tied to a test; the design's Goals list names no proofs itself. The only soft spot is that the `_()` lookup is left outside the guard.
- judge note: All atoms are stated, and the plan gives concrete code locations and deterministic tests. O-3 and O-4 are met by construction, by guarding the whole `echo` call at the central abort handler, rather than by enumerating each case with its own test. The acceptance count uses the plan's five Review Focus items; the design's Goals list does not name proofs itself.
- judge note: All atoms are addressed, with concrete code locations and deterministic tests. Acceptance criteria were counted from the spec's five Goals, four of which map to tests in the plan and one (the changelog) to prose only. R-2 is marked covered although the `_()` lookup and a few bytecode-level windows remain unguarded, which the spec partly acknowledges.

### click-keyboardinterrupt-prompt-race · superpowers · r2

- judge note: The plan is very concrete and wraps all cleanup prints, but it knowingly leaves a window between the print and the exit or raise, so the race is narrowed rather than closed. It also adds a prompt() change in termui.py and a utils helper beyond Command.main(). The acceptance count uses the plan's Global Constraints, excluding the CPU cap.
- judge note: The spec guards each cleanup print instead of closing the race, and says outright that a residual window remains, which contradicts R-2. It also changes prompt() in termui.py and adds a helper in utils.py, going beyond a fix confined to Command.main (O-8 partial), though it adds no public API. Acceptance criteria are counted from the plan's five Review Focus items; the Global Constraints bullets name no proofs of their own and are not counted.
- judge note: The spec is very concrete, with exact sites and tests, but it knowingly leaves a residual window, so the race is narrowed rather than closed (R-2). It also adds a utils helper and a termui `prompt()` change beyond the `Command.main()` abort handling (O-8). Acceptance criteria were counted from the plan's Global Constraints, excluding the CPU cap; the signal-handling and changelog items have no machine proof.

### cobra-flag-value-subcommand · harnu-spec · r1

- judge note: The core fix is specified in detail, with measured rows, a named helper and its index derivation, and a named test for every behavioural criterion. Aliases, prefix matching, CalledAs, the help command and shell completion are never mentioned. The review log keeps some stale statements, such as F-29 calling D-1 open, which I treated as history rather than as contradictions.
- judge note: The core design (an index-returning flag walk and removal by position) is precise, with measured baselines and a named test for every behaviour criterion. It says nothing about aliases, prefix matching, `CalledAs`, the `help` command or shell completion. Mixed short and long flags are covered by the design but have no dedicated test.
- judge note: The design for the core fix is precise (position-based removal through a shared walk), with 16 machine-runnable criteria backed by a measured behavior table. It never mentions aliases, prefix matching, `help` or shell completion. O-2 and O-7 rest on the general design, since mixed short/long flags, several colliding values and parent-name collisions at depth have no dedicated check.

### cobra-flag-value-subcommand · harnu-spec · r2

- judge note: The algorithm, token rules and expected results are precise, and all nine acceptance criteria name a runnable proof. Aliases, prefix matching, `help` and shell completion are not mentioned. Unrelated root positional args are not addressed, and flag values not selecting a subcommand rests only on the unchanged `stripFlags`.
- judge note: The token-walking rules are precise and backed by test tables, and all nine acceptance criteria name a runnable proof. Aliases and prefix matching, the help command and shell completion are never addressed. Flag values not selecting a subcommand rests only on the remark that the unchanged stripFlags already skips them, with no check for unrelated root positional args.
- judge note: The core fix is specified very precisely, with token rules, two test trees, expected-value tables and a named proof for every acceptance criterion. Aliases, prefix matching, the help command and shell completion are never mentioned. Unaffected root positional args and flag-values-only invocations are only implied by leaving stripFlags unchanged.

### cobra-flag-value-subcommand · superpowers · r1

- judge note: The bundle gives a precise algorithm and a 12-row test table with expected failures, leaving essentially no behavioral choices open. It never mentions the help command, shell completion or CalledAs, and has no test for prefix matching or TraverseChildren. Acceptance criteria were counted as the 12 table cases plus the full-suite and gofmt commands.
- judge note: The removal algorithm and its boundaries are precisely specified, with a 12-case table backed by run commands; the criteria count is those 12 cases plus the full-suite and gofmt checks. Help, completion and `CalledAs` are never addressed, and prefix matching is only asserted to need no special handling, with no test. Combined shorthands are explicitly left broken as a stated non-goal.
- judge note: The core fix is specified precisely, with a concrete algorithm and a 12-case table with expected values. Help, completion and CalledAs are not addressed. The acceptance count takes the 12 table cases plus the full-suite and gofmt checks as the pass/fail list.

### cobra-flag-value-subcommand · superpowers · r2

- judge note: The fix algorithm and its test tables are precise, with concrete inputs and outputs, but aliases, prefix matching, `help` and completion are not addressed beyond expecting existing completion tests to pass. The acceptance count is the 13 unit rows plus 10 end-to-end cases. The design names the `executeCommand` helper while the plan uses `executeCommandC`, which I treated as a minor wording difference rather than a contradiction.
- judge note: The algorithm, its flag rules and the test tables are precise and leave essentially no behavioral choice open. Aliases and prefix matching, help and completion behavior are never stated, and `-z one -o one two` is mentioned without an expected result or test. The total counts the 13 unit rows, 10 end-to-end cases and 1 full-suite and vet check.
- judge note: The core fix is specified precisely, with exact flag-consumption rules, signature, call site and table-driven expected outputs. Aliases, prefix matching, `help` and completion are never addressed as behaviors, and `-z one -o one two` is mentioned only as a likely misreport, with no stated expected result or test. The acceptance count is the 13 unit rows, 10 end-to-end cases, the full test suite and vet.

### commander-hook-process-env · harnu-spec · r1

- judge note: The spec is very thorough on dispatch paths, non-firing cases and nesting, and every acceptance criterion names a test or script. O-11 is only partial: env source is asserted, but CLI > env > default precedence and custom-parser handling of env values are never stated. The claim that an async listener under .parse() lets the subcommand read the environment first should be checked against _chainOrCall; it is not verifiable from the bundle and is not counted as a contradiction.
- judge note: Very thorough, with exact dispatch paths, non-firing cases and runnable proofs; O-11 is only implied (source `env` in AC-4 and AG-1), with CLI-over-env precedence and the custom parser never stated. Listener order (O-5) is stated in S-1 but no AC tests it. From my knowledge of Commander, not checked against the repository, _chainOrCall defers the next step on any returned promise even under .parse(), so the claim that the subcommand would read the environment first is probably false.
- judge note: The spec is very thorough on dispatch paths, non-firing cases and nesting, and every acceptance criterion names a test or script; custom parsers and CLI-over-env precedence are only implied, and multiple-listener order is stated but has no criterion. From my own knowledge of Commander, not verified against the repository, _chainOrCall defers the next step with .then() on a returned promise, so the claim that under .parse() the subcommand reads the environment first looks wrong and would be copied into the README.

### commander-hook-process-env · harnu-spec · r2

- judge note: The dispatch paths, including alias, default, legacy '*', executable and help, are specified in detail, and every acceptance criterion names a runnable proof. The main gap is listener failure behaviour; option precedence and custom parsing of environment values are only implied by leaving env parsing unchanged. Stale statements in the review log (critics.md) were treated as history, not as contradictions.
- judge note: The dispatch cases, timing and test setups are specified in great detail, and every acceptance criterion names a command or a named test. The main gap is listener failure (throw or reject), which is never mentioned. Some older entries in the critics.md log (for example F-36 on the spawn mock and F-38 on README help wording) were superseded by later rounds; they were read as history, not counted as contradictions.
- judge note: The spec is very thorough on dispatch paths, timing and proofs, including fallback to default and `*` commands. Its main gap is listener error behaviour; option precedence and custom-parser handling for env values are only implied by leaving `_parseOptionsEnv` unchanged. AC-15 has a script proof, but much of its content is left to reviewer reading.

### commander-hook-process-env · superpowers · r1

- failed: scope when hooks at each level then outermost fires first::scope when hooks at each level then outermost fires first
- failed: scope when nested subcommands then program hook fires once for direct subcommand::scope when nested subcommands then program hook fires once for direct subcommand
- judge note: The bundle is very detailed and nearly decision-free, with a named Jest or tsd check for almost every behaviour. Its main divergence is that ancestor hooks also fire for deeper dispatches, which contradicts direct-subcommand-only scoping and its own README bullet. enablePositionalOptions is never mentioned, aliases are not stated, and env precedence, source and custom parsing are only implied by leaving the parse order unchanged.
- judge note: The bundle is very detailed, with named tests, exact commands and an explicit implementation path, leaving little open. Its main divergence is that ancestor hooks fire for deeper dispatches, which contradicts the direct-subcommand-only requirement and also its own README and CHANGELOG wording. enablePositionalOptions is never mentioned, and alias dispatch and env source/custom-parser behaviour are only implicit.
- judge note: The bundle is very precise about the implementation point, async chaining, errors and tests, leaving almost nothing open. Its main divergence is that ancestor hooks are inherited by nested dispatches, which contradicts O-2 and O-4 and clashes with its own 'direct subcommand' documentation text. Positional options and aliases are not addressed, and option precedence is only protected indirectly by a non-goal on parse order.

### commander-hook-process-env · superpowers · r2

- failed: scope when hooks at each level then outermost fires first::scope when hooks at each level then outermost fires first
- failed: scope when nested subcommands then program hook fires once for direct subcommand::scope when nested subcommands then program hook fires once for direct subcommand
- judge note: The bundle is very concrete, with named tests, call sites and commands. It deliberately runs ancestors' `preSubcommand` listeners at every nested level, passing non-direct subcommands to them, which contradicts O-2 and O-4. Positional options are absent and alias dispatch is only implied through `_dispatchSubcommand`.
- judge note: The bundle is detailed and internally consistent, but it deliberately makes ancestor listeners fire for deeper dispatches, with a non-direct subcommand as the second argument, which contradicts O-2 and O-4. `enablePositionalOptions` is never mentioned, and alias dispatch is only implied by 'every call of `_dispatchSubcommand`'. The acceptance count takes the plan's 16 Jest tests, the full-suite and lint run, the typings test, two Readme updates and the example run.
- judge note: The bundle is very concrete, with exact code locations, signatures and test assertions. Its main departure from the atoms is deliberate: ancestor `preSubcommand` hooks are inherited and re-fire at each nested level, so an owning command can receive a non-direct subcommand as the second argument. `enablePositionalOptions` is never addressed, and alias dispatch is covered only implicitly through `_dispatchSubcommand`.

### ofetch-native-json-parse · harnu-spec · r1

- judge note: The spec is very detailed, with exact fixtures, README text and a machine-runnable proof for every acceptance criterion. The gaps are that it never states the `undefined` result for null-body responses, the Blob and stream behaviour, or the parsed value seen by `$fetch.raw` and `onResponse` on success. Its `204` handling is muddled and deferred to the operator.
- judge note: The spec is very prescriptive, with named fixtures, exact README text, and a test or script proof for every acceptance criterion. The native-parser edge cases (non-standard literals, `__proto__`, number precision) are not named but follow from the mandated `res.json()` with no fallback, so they were counted as covered. The weak spots are the confused 204 handling and that unchanged non-JSON types and the no-body `undefined` result are never stated as requirements.
- judge note: The core parsing, error and override behaviour is precisely specified, and every acceptance criterion names a runnable proof. Success-path exposure on `_data` and `onResponse`, and preservation of Blob and event-stream responses, are not stated. The 204 handling text is muddled about whether the result is "" or never parsed.

### ofetch-native-json-parse · harnu-spec · r2

- judge note: The spec fixes the code, README text, test server and PR title, leaving almost nothing open; it also deliberately changes the missing or empty content-type default to text, which goes beyond the listed atoms. O-3, O-4, O-8, O-9 and O-10 follow from `res.json()` and unchanged code paths but have no dedicated acceptance test. G-1 is loosely worded because it omits the explicit `responseType` exception that NG-2 and NG-5 supply, and some review-log evidence (F-5, F-31) describes superseded test-server designs.
- judge note: The spec fixes the code, routes, README text and failure semantics almost completely; O-3, O-4, O-8 and O-10 follow from the prescribed `res.json()` block and unchanged pipeline, but no acceptance criterion tests them directly. It also changes the no-content-type default from JSON to text, which no atom asks for, though it is recorded as decision D-1 and listed as a breaking change. Some earlier dispositions in critics.md (for example F-5's hand-built `Response` routes) are superseded by later ones and were treated as review history, not contradictions.
- judge note: The spec is highly prescriptive, giving exact code, README text, test server and proof commands. O-3, O-4 and parts of O-8 and O-10 follow from the mandated `res.json()` code and unchanged flow, but no acceptance criterion tests them directly. It also changes the default for a missing or empty content-type to text, a breaking change beyond the listed atoms, recorded as decision D-1.

### ofetch-native-json-parse · superpowers · r1

- judge note: O-8 and O-10 are partial because the bundle never states that a valid-JSON 4xx reaches error.data, _data and ignoreResponseError, or that onResponse sees the parsed value; both are only implied by leaving the existing flow in place. The criteria count uses the design's eight Goals, mapped to the plan's tests and commands, with the README content goal checked only in prose apart from a grep for `destr`. The lenient no-content-type path is an addition outside the atoms and is clearly specified.
- judge note: All atoms are covered, though O-4, O-8 (valid-body 4xx and ignoreResponseError) and O-10 (onResponse value) rest mainly on native parsing and unchanged code paths, with no dedicated tests. Acceptance criteria were counted from the design's 8 Goals, with the README wording goal treated as prose-checked apart from the grep for destr. Goal 2's reference to detectResponseType would also include the missing-header case, but Goal 5 clearly carves it out, so it is not counted as a contradiction.
- judge note: The bundle is very complete and settles nearly every behavioural edge, with named tests for the risky ones. The main gap is that valid-JSON 4xx behaviour (`error.data`, `response._data`, `ignoreResponseError`) is never stated or tested, and `onResponse` seeing the parsed value is only implied. Acceptance criteria were counted as the 8 design goals plus the 5 Review Focus items, with the README prose goal counted as not executable.

### ofetch-native-json-parse · superpowers · r2

- judge note: The spec is very thorough and settles nearly all observable behaviour, including error ordering, retries and hooks. It also adds a behaviour change that no atom asks for: responses without a content-type are now returned as text instead of being parsed, flagged as the author's own call. The only atom gap is that `ignoreResponseError` is never mentioned.
- judge note: The bundle is precise and covers nearly every atom; the gaps are that ignoreResponseError, error.response._data and onResponse seeing the parsed value are never stated and are only preserved implicitly by unchanged code. It also adds a scope change beyond the atoms (header-less responses become text), flagged as the author's own call. Acceptance criteria were counted as the spec's seven Goals, with Goals 1-5 backed by a command or named test in the plan.
- judge note: The bundle is very specific, with explicit error semantics and concrete tests, and almost every atom is settled. It adds a behaviour change beyond the atoms (responses without a content-type become text), flagged as the author's own call. `ignoreResponseError` is never mentioned, and 204/205/304/HEAD handling relies on the existing `hasBody` check without stating the `undefined` result or testing it.

### sqlite-utils-json-key · harnu-spec · r1

- failed: tests.test_hidden_bakeoff::test_docs_cli_and_python_api_mention_options
- judge note: The spec is very thorough on option semantics, error cases and format interactions, and every acceptance criterion names a test or script. The main gaps are that standard input is never mentioned, one decision (D-4) remains open, and the existing-suite and no-changelog requirements are not stated explicitly. `docs/python-api.rst` is deliberately left unedited and covered through the autodoc docstring instead.
- judge note: The spec is very detailed on error cases, format interactions and code placement, and every acceptance criterion names a test or script. Standard input is never mentioned. The no-changelog/no-version-bump limit and the requirement that the existing suite keep passing are not stated explicitly, and one decision (D-4) is left formally open with a default.
- judge note: The behaviour rules are very thorough, and every acceptance criterion names a test or script. Standard input is never mentioned. `docs/python-api.rst` is deliberately left unedited in favour of the autodoc docstring, no AC requires the whole existing suite to pass, and D-4 is still open, though it has a stated default.

### sqlite-utils-json-key · harnu-spec · r2

- judge note: The spec carries essentially all request and operator atoms with precise error rules and a machine-runnable proof for every acceptance criterion. The main gaps are the open D-4, which gates the `memory` slice, and the absence of an explicit requirement that the existing suite keep passing.
- judge note: The spec is very thorough, with exact rules, combinations and a machine-runnable proof for every acceptance criterion. Its main gap is the open D-4 decision. The requirement that the existing test suite keeps passing is implied by the unchanged-behaviour goal but never stated as a check.
- judge note: The spec carries every request atom and nearly every operator atom with precise rules and a named test or script for each of its 18 acceptance criteria. The main gaps are the still-open D-4, which gates the `memory` slice, and the lack of an explicit requirement that the existing suite keeps passing. I found no pair of statements that cannot both hold; the atoms were judged from the bundle alone.

### sqlite-utils-json-key · superpowers · r1

- failed: tests.test_hidden_bakeoff::test_bulk_auto_key
- failed: tests.test_hidden_bakeoff::test_docs_cli_and_python_api_mention_options
- failed: tests.test_hidden_bakeoff::test_key_object_value_is_one_row
- failed: tests.test_hidden_bakeoff::test_memory_csv_alongside_json_is_unaffected
- failed: tests.test_hidden_bakeoff::test_rows_from_file_detected_csv_is_unchanged
- judge note: Very detailed bundle with exact messages, tests and file locations, leaving little open. It departs from the answer sheet by excluding `bulk`, rejecting an object value under `--key`, and failing `memory` on CSV files instead of skipping them. Table naming in `memory` is only implied by examples, and the Python API docs are covered only through the docstring.
- judge note: The bundle is very detailed, with exact messages and named tests for nearly every behaviour rule. It departs from the operator answers by excluding bulk, rejecting an object value under --key, and failing memory on non-JSON files instead of skipping CSV. Acceptance criteria were counted as the spec's 12 required-test bullets plus 5 docs bullets, with the cog regeneration the only docs item that has a machine check of its own.
- judge note: The bundle is very detailed and internally almost fully settled, with concrete tests and messages. It diverges from the answer sheet by excluding `bulk`, rejecting an object value under `--key`, and making `memory` fail on CSV files instead of skipping them. The `memory` table-naming rule appears only implicitly through examples.

### sqlite-utils-json-key · superpowers · r2

- failed: tests.test_hidden_bakeoff::test_docs_cli_and_python_api_mention_options
- failed: tests.test_hidden_bakeoff::test_key_object_value_is_one_row
- failed: tests.test_hidden_bakeoff::test_memory_csv_alongside_json_is_unaffected
- failed: tests.test_hidden_bakeoff::test_memory_options[option0]
- failed: tests.test_hidden_bakeoff::test_memory_options[option1]
- failed: tests.test_hidden_bakeoff::test_memory_stdin_key
- failed: tests.test_hidden_bakeoff::test_rows_from_file_auto_key
- failed: tests.test_hidden_bakeoff::test_rows_from_file_auto_key_no_candidate_raises
- failed: tests.test_hidden_bakeoff::test_rows_from_file_auto_key_on_top_level_list_is_a_no_op
- failed: tests.test_hidden_bakeoff::test_rows_from_file_auto_key_several_candidates_raises
- failed: tests.test_hidden_bakeoff::test_rows_from_file_both_raises_value_error
- failed: tests.test_hidden_bakeoff::test_rows_from_file_detected_csv_is_unchanged
- failed: tests.test_hidden_bakeoff::test_rows_from_file_explicit_non_json_format_raises[Format.CSV]
- failed: tests.test_hidden_bakeoff::test_rows_from_file_explicit_non_json_format_raises[Format.NL]
- failed: tests.test_hidden_bakeoff::test_rows_from_file_explicit_non_json_format_raises[Format.TSV]
- failed: tests.test_hidden_bakeoff::test_rows_from_file_key
- failed: tests.test_hidden_bakeoff::test_rows_from_file_key_on_top_level_list_raises
- failed: tests.test_hidden_bakeoff::test_rows_from_file_missing_key_raises
- failed: tests.test_hidden_bakeoff::test_top_level_list_unchanged_with_auto_key
- judge note: The bundle is very precise for the CLI path, with exact messages, wiring points and runnable tests. It deliberately excludes memory and rows_from_file(), errors on an object value under --key, and errors on --auto-key with a top-level list, all of which diverge from the operator answers. The acceptance count takes the plan's named test functions, plus the full test/lint run, plus the docs step as the one prose check.
- judge note: The bundle is very precise and testable for the CLI, with exact messages and wiring. It deliberately excludes memory and rows_from_file(), and it makes an object value under --key and --auto-key on a top-level list into errors, all of which diverge from the answer sheet. The acceptance count takes the plan's 19 named tests plus the test/lint run and the docs step.
- judge note: The bundle is very precise and testable for the CLI, with exact messages and named tests. It diverges from the answer sheet by excluding memory and rows_from_file(), rejecting an object value under --key, and making --auto-key on a top-level list an error.
