# ほかの言葉のページ

- 元は日本語のページ (`public/index.html`・`question.html`・`pass.html`・`labs.html`) だけ。`npm run export:shell` が `public/<lang>/` と `public/i18n/<lang>.js` を書き出す。手で直さない。
- 訳は `scripts/i18n/<lang>.json` (日本語の文 → 訳)。日本語を変えたら、10 の言葉すべてに訳を足すまで止まる。足りない文は `node scripts/i18n.ts --missing`。
- 置いていないもの: 予定、購入画面、規約、くわしいつなぎ方。規約に日本語で同意してもらうため、購入は `/pass#buy` へ送る。
- 訳は AI が作った。母語話者の確認はまだ。
