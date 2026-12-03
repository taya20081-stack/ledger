---
name: ui-ux-pro-max
description: 檢視或設計介面時，用「無障礙 > 觸控 > 效能 > 風格 > 版面 > 字色 > 動畫 > 表單 > 導覽 > 圖表」的優先序逐項檢查。精簡版，只含優先序表，不含腳本。
---

# UI/UX Pro Max（精簡版優先序）

來源：https://github.com/nextlevelbuilder/ui-ux-pro-max-skill（MIT License，Copyright (c) 2024 Next Level Builder），
釘在 commit 9ef93c0d87e466c23a5352ca0bc59f10c5fcca9f，檔案 `.claude/skills/ui-ux-pro-max/SKILL.md`。
本檔只摘錄其「規則類別與優先序」表；原版附的 Python 搜尋腳本與資料庫刻意不放進來（本專案用不到，也不放會執行的程式）。

適用：改動畫面外觀、互動或操作流程時。純後端、資料、排程不適用。
本專案基準：iPhone 16 Pro（402×874），細節見 AGENTS.md。

## Rule Categories by Priority

依優先序 1→10 決定先看哪一類。

| Priority | Category | Impact | Domain | Key Checks (Must Have) | Anti-Patterns (Avoid) |
|----------|----------|--------|--------|------------------------|------------------------|
| 1 | Accessibility | CRITICAL | `ux` | Contrast 4.5:1, Alt text, Keyboard nav, Aria-labels | Removing focus rings, Icon-only buttons without labels |
| 2 | Touch & Interaction | CRITICAL | `ux` | Min size 44×44px, 8px+ spacing, Loading feedback | Reliance on hover only, Instant state changes (0ms) |
| 3 | Performance | HIGH | `ux` | WebP/AVIF, Lazy loading, Reserve space (CLS < 0.1) | Layout thrashing, Cumulative Layout Shift |
| 4 | Style Selection | HIGH | `style`, `product` | Match product type, Consistency, SVG icons (no emoji) | Mixing flat & skeuomorphic randomly, Emoji as icons |
| 5 | Layout & Responsive | HIGH | `ux` | Mobile-first breakpoints, Viewport meta, No horizontal scroll | Horizontal scroll, Fixed px container widths, Disable zoom |
| 6 | Typography & Color | MEDIUM | `typography`, `color` | Base 16px, Line-height 1.5, Semantic color tokens | Text < 12px body, Gray-on-gray, Raw hex in components |
| 7 | Animation | MEDIUM | `ux`, `gsap` | Context-aware timing, Motion conveys meaning, Spatial continuity | One duration for every transition, Animating width/height, No reduced-motion |
| 8 | Forms & Feedback | MEDIUM | `ux` | Visible labels, Error near field, Helper text, Progressive disclosure | Placeholder-only label, Errors only at top, Overwhelm upfront |
| 9 | Navigation Patterns | HIGH | `ux` | Predictable back, Bottom nav ≤5, Deep linking | Overloaded nav, Broken back behavior, No deep links |
| 10 | Charts & Data | LOW | `chart` | Legends, Tooltips, Accessible colors | Relying on color alone to convey meaning |
