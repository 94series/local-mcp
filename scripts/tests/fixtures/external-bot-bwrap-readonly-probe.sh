#!/usr/bin/bash
set -eu

printf 'uid='
id -u
printf 'gid='
id -g
printf 'user_namespace='
readlink /proc/self/ns/user
printf 'network_namespace='
readlink /proc/self/ns/net
printf 'uid_mapping\n'
cat /proc/self/uid_map
printf 'root_filesystem='
stat -f -c %T /
printf 'network_interfaces\n'
ip -o link show
printf 'network_routes\n'
ip route show
for forbidden in /home /mnt /run; do
  if [ -e "$forbidden" ]; then
    printf 'unexpected_host_mount\n'
    exit 1
  fi
done
printf 'host_paths_absent\n'
