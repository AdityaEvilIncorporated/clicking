// Vite `?url` imports: the bundler emits the file as a hashed same-origin asset (no CDN).
declare module '*?url' {
  const url: string;
  export default url;
}
