@echo off
setlocal
rem Keep inherited Node flags from breaking the launcher or its child processes.
set "NODE_OPTIONS="
pushd "%~dp0" || exit /b 1

if not exist "package.json" goto wrong_folder
if not exist "package-lock.json" goto wrong_folder
where node.exe >nul 2>&1 || goto missing_node
where npm.cmd >nul 2>&1 || goto missing_node
node.exe -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major < 22 || (major === 22 && minor < 12) ? 1 : 0)"
if errorlevel 1 goto missing_node

rem Keep downloads, temporary files and the test profile on the project's drive.
set "STEP=Preparacao da pasta temporaria"
if not exist ".tmp" mkdir ".tmp"
if not exist ".tmp" goto failed
set "TEMP=%CD%\.tmp"
set "TMP=%TEMP%"
set "npm_config_cache=%TEMP%\npm-cache"
set "ELECTRON_CACHE=%TEMP%\electron-cache"

if not exist "node_modules\.bin\electron-vite.cmd" goto install_dependencies
if not exist "node_modules\.bin\install-electron.cmd" goto install_dependencies
if not exist "node_modules\.spikergpt-package-lock.json" goto install_dependencies
fc /b "package-lock.json" "node_modules\.spikergpt-package-lock.json" >nul 2>&1
if not errorlevel 1 goto setup_electron

:install_dependencies
set "STEP=Instalacao das dependencias"
echo Instalando dependencias...
call npm.cmd ci
if errorlevel 1 goto failed
copy /y "package-lock.json" "node_modules\.spikergpt-package-lock.json" >nul
if errorlevel 1 goto failed

:setup_electron
if exist "node_modules\electron\dist\electron.exe" goto setup_resources
set "STEP=Instalacao do Electron"
call "node_modules\.bin\install-electron.cmd"
if errorlevel 1 goto failed

:setup_resources
set "STEP=Geracao dos icones"
call npm.cmd run icon
if errorlevel 1 goto failed
set "STEP=Preparacao do tunel"
call npm.cmd run tunnel -- --if-missing
if errorlevel 1 goto missing_tunnel
if not exist "resources\tunnel\tunnel-client.exe" goto missing_tunnel
if not exist "resources\tunnel\cloudflared.exe" goto missing_tunnel

:compile
set "STEP=Compilacao do SpikerGPT"
call npm.cmd run build
if errorlevel 1 goto failed
set "STEP=Migracao do perfil"
set "SPIKERGPT_PROFILE=%APPDATA%\SpikerGPT"
set "SPIKERGPT_PREVIOUS=%CD%\.tmp\profile"
if not "%~1"=="" set "SPIKERGPT_PREVIOUS=%~f1\.tmp\profile"
if not "%~1"=="" if not exist "%SPIKERGPT_PREVIOUS%\" goto missing_previous_profile
node.exe scripts\migrate-launch-profile.mjs "%SPIKERGPT_PROFILE%" "%SPIKERGPT_PREVIOUS%"
if errorlevel 1 goto failed
set "STEP=Inicializacao do SpikerGPT"
echo Abrindo o SpikerGPT. Mantenha esta janela aberta.
"node_modules\electron\dist\electron.exe" . "--user-data-dir=%SPIKERGPT_PROFILE%" --lang=pt-BR
if errorlevel 1 goto failed
popd
exit /b 0

:wrong_folder
echo Extraia o ZIP e execute Iniciar.bat na pasta que contem package.json.
goto stop

:missing_node
echo Instale o Node.js 22.12 ou superior com npm e abra o Iniciar.bat novamente.
goto stop

:missing_previous_profile
echo Nao encontrei .tmp\profile na pasta antiga informada.
goto stop

:missing_tunnel
echo.
echo O cliente de tunel ficou indisponivel. Abrindo o SpikerGPT mesmo assim.
echo Voce pode usar a configuracao local e tentar preparar o tunel novamente depois.
goto compile

:failed
echo.
echo Falha na etapa: %STEP%.
echo Confira a mensagem acima antes de tentar novamente.

:stop
popd
pause
exit /b 1
