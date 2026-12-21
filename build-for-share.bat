@echo off
cd /d "%~dp0"
call npm run build
echo.
echo Build finished. Upload the "dist" folder to Cloudflare Pages or Netlify Drop to share,
echo or run: npm run preview -- --open
pause