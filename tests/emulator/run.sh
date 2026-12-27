#!/bin/sh
# エミュレーターを起動した状態で: sh tests/emulator/run.sh login 3  → login を3組に分けて並行実行
name=$1; n=${2:-1}; dir=$(mktemp -d); i=1
while [ $i -le $n ]; do
  env -u FIREBASE_CONFIG -u GOOGLE_CLOUD_PROJECT GCLOUD_PROJECT=demo-$name-$i TEST_PROJECT=demo-$name-$i PART=$i/$n node tests/emulator/$name.test.mjs > $dir/$i 2>&1 &
  i=$((i+1))
done
wait
cat $dir/* | grep -v '✅'
rm -r $dir
