@echo off
cd /d "%~dp0..\..\apps\desktop"
F:\software\node.js\npm.cmd run dev > "%~dp0dev.log" 2>&1
