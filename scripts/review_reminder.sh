#!/usr/bin/env bash
# 由 review-reminder.yml 執行：更新還沒關閉的提醒 issue，沒有才開新的。
set -euo pipefail

label="定期查核"
body="${RUNNER_TEMP}/review.md"
args=(--output "$body")
# 示範資料只在手動執行時產生清單，避免每週提醒虛構的卡片。
if [ "$GITHUB_EVENT_NAME" = "schedule" ]; then args+=(--skip-demo); fi

count=$(python3 "$(dirname "$0")/review_due.py" "${args[@]}")
if [ "$count" = "skip" ]; then
  echo "目前是示範資料，略過。"
  exit 0
fi

number=$(gh issue list --app github-actions --label "$label" --state open --limit 1 --json number --jq '.[0].number // empty')
if [ -n "$number" ]; then
  gh issue edit "$number" --body-file "$body"
elif [ "$count" -gt 0 ]; then
  gh label create "$label" --color 8250DF --description "每週自動產生的查核清單" || true # 已存在時會失敗，可以忽略
  gh issue create --title "定期查核：需要對照官網的卡片" --label "$label" --body-file "$body"
else
  echo "沒有需要查核的卡片，不開 issue。"
fi
