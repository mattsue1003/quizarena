#!/bin/bash
# 雙擊這個檔案即可啟動 QuizArena（需要 Python 3）
cd "$(dirname "$0")"
(sleep 1.5; open "http://localhost:8000/teacher") &
python3 server.py
