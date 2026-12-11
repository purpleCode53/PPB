#!/bin/sh
# Stands in for `claude -p --output-format json`: succeeds, but the answer is not a JSON array.
cat >/dev/null
echo '{"type":"result","subtype":"success","is_error":false,"result":"Sure! Here is the translation of your page, I hope it helps."}'
