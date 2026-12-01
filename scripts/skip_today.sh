#!/usr/bin/env bash
# 判斷今天（台北時間）是否略過價格／匯率更新。用法：skip_today.sh prices|rates
# 規則：1) 台灣國定假日（scripts/tw-holidays.txt）一律略過；
#       2) 週六、週日略過，只保留「補抓」排程：
#          prices：週六 06:30（補週五美股收盤）、週六 09:10（補當週資料）
#          rates：週六 00:05（補週五臺銀牌價）；週日 00:05 無新資料，略過
#       每日 14:25 的外部觸發（workflow_dispatch）不是補抓，週末略過。
# 環境變數：SCHEDULE（github.event.schedule）；測試用 TEST_DATE（YYYY-MM-DD）。
set -u
mode="${1:?prices|rates}"; sched="${SCHEDULE:-}"
d="${TEST_DATE:-$(TZ=Asia/Taipei date +%F)}"; dow=$(date -d "$d" +%u)   # 6=週六 7=週日
out="${GITHUB_OUTPUT:-/dev/stdout}"
skip(){ echo "skip=true" >> "$out"; echo "$d 略過：$1"; exit 0; }
grep -q "^${d:0:4}-" scripts/tw-holidays.txt || echo "::warning::scripts/tw-holidays.txt 尚未涵蓋 ${d:0:4} 年，請補上國定假日"
grep -q "^$d " scripts/tw-holidays.txt && skip "台灣國定假日"
if [ "$dow" -ge 6 ]; then
  case "$mode:$sched:$dow" in
    prices:'30 22 * * 1-5':6|prices:'10 1 * * 6':6|rates:'5 16 * * *':6) echo "$d 週末補抓排程，照常執行" ;;
    *) skip "週末非補抓排程" ;;
  esac
fi
