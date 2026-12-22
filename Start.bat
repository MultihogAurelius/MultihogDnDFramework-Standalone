@echo off
pushd %~dp0
if exist node_modules\.bin\eslint.cmd (
    call npm install --no-save --no-audit --no-fund --loglevel=error --no-progress --include=dev --ignore-scripts
) else (
    call npm install --no-save --no-audit --no-fund --loglevel=error --no-progress --omit=dev --ignore-scripts
)
set NODE_ENV=production
node server.js %*
pause
popd
