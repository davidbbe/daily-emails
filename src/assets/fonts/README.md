`Geist-Regular.ttf` is the unmodified font bundled with Next.js 16.3.8
(`next/dist/compiled/@vercel/og/Geist-Regular.ttf`), from
[Geist](https://github.com/vercel/geist-font). Its SIL Open Font License is in
`OFL.txt`.

The operations email renderer uses OpenType.js to convert chart labels to SVG
paths before Sharp creates PNG attachments. Keep this file in the daily-brief
route's output trace so serverless rendering needs no system fonts or font downloads.
