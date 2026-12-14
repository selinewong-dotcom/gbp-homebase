dummy notes for seline

basic built in template for tsx: 
this generates basic frontend structure, including files such as:
- package.json
- vite.config.ts
- tsconfig.json
- index.html
- src/main.tsx
```sh
npm create vite@latest gbp-homebase -- --template react-ts
cd gbp-homebase
npm install
```
and 
```sh
cargo new engine --lib --name homebase
cargo new engine/server --bin --name homebase-ws
```
to init rust
