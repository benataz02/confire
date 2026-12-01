#!/bin/sh
# confire.ai's demo/testing stack in a VM on this laptop (DEPLOY.md): QEMU + KVM, Ubuntu's cloud image
# prepared by cloud-init. Cloudflare reaches it through a tunnel (compose service `cloudflared`), so
# nothing is published but SSH on 127.0.0.1:2222.
#   create              a new VM (then DEPLOY.md §1: .env, data)
#   start | stop        on / off (a clean shutdown); status. start ships what main gained meanwhile
#   deploy              ship main if the VM is on: push it into the VM, build there (update.sh), and
#                       the site too when apps/site changed. The commit hook (deploy/hooks) runs it
#   site                build apps/site here and switch the VM's ~/site/current to it
#   ssh [user [cmd…]]   deploy by default; ubuntu has sudo
# Needs: qemu-base libisoburn (pacman).
# shortcut: one VM, user-mode networking, no libvirt; enough for demos, not for real prod.
set -eu

DIR=${CONFIRE_VM_DIR:-$HOME/vms/confire}
IMG=ubuntu-26.04-server-cloudimg-amd64.img
URL=https://cloud-images.ubuntu.com/releases/26.04/release/$IMG
PORT=2222
ROOT=$(cd "$(dirname "$0")/.." && pwd)
LOG=$DIR/deploy.log
SSH="ssh -p $PORT -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=$DIR/known_hosts"

running() { [ -f "$DIR/pid" ] && kill -0 "$(cat "$DIR/pid")" 2>/dev/null; }

case ${1:-} in
create)
  [ -e "$DIR/disk.qcow2" ] && { echo "vm.sh: $DIR/disk.qcow2 exists" >&2; exit 1; }
  mkdir -p "$DIR"
  [ -f "$DIR/$IMG" ] || curl -fL --progress-bar -o "$DIR/$IMG" "$URL"
  qemu-img create -f qcow2 -F qcow2 -b "$DIR/$IMG" "$DIR/disk.qcow2" 40G
  key=$(cat "$HOME"/.ssh/id_ed25519.pub)
  mkdir -p "$DIR/seed"
  printf 'instance-id: confire-vm\nlocal-hostname: confire-vm\n' > "$DIR/seed/meta-data"
  cat > "$DIR/seed/user-data" <<EOF
#cloud-config
users:
  - name: ubuntu
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys: ["$key"]
  - name: deploy
    shell: /bin/bash
    ssh_authorized_keys: ["$key"]
package_update: true
package_upgrade: true
packages: [docker.io, docker-buildx, docker-compose-v2, git, unattended-upgrades]
write_files:
  - path: /etc/docker/daemon.json
    content: '{ "log-driver": "local", "log-opts": { "max-size": "20m", "max-file": "5" } }'
runcmd:
  - usermod -aG docker deploy
  - systemctl restart docker
  - sudo -iu deploy git clone https://github.com/benataz02/confire.git /home/deploy/confire
  - sudo -iu deploy sh -c 'curl -fsSL https://claude.ai/install.sh | bash'
EOF
  xorriso -as mkisofs -quiet -o "$DIR/seed.iso" -V cidata -J -r "$DIR/seed"
  "$0" start
  echo "waiting for cloud-init (a few minutes)…"
  until $SSH -o ConnectTimeout=3 ubuntu@127.0.0.1 true 2>/dev/null; do sleep 3; done
  $SSH ubuntu@127.0.0.1 cloud-init status --wait
  ;;
start)
  running && { echo "already running"; exit 0; }
  # 8 vCPU / 8 GB: the image (three UI5 builds, the agent's Go and .NET) is built in here.
  qemu-system-x86_64 -name confire -enable-kvm -cpu host -smp 8 -m 8G \
    -drive file="$DIR/disk.qcow2",if=virtio \
    -drive file="$DIR/seed.iso",media=cdrom,readonly=on \
    -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$PORT-:22 \
    -display none -daemonize -pidfile "$DIR/pid"
  echo "started; the stack comes up by itself (restart: unless-stopped). Catching up main: $LOG"
  nohup "$0" deploy >> "$LOG" 2>&1 &
  ;;
stop)
  running || { echo "not running"; exit 0; }
  # A clean ACPI shutdown, so Postgres stops cleanly; QEMU exits when the guest powers off.
  $SSH ubuntu@127.0.0.1 sudo poweroff || true
  while running; do sleep 1; done
  echo stopped
  ;;
status) running && echo running || echo stopped ;;
deploy)
  # One at a time: a commit landing mid-build waits here, then ships whatever main is by then.
  exec 9> "$DIR/deploy.lock"
  flock 9
  running || { echo "VM off: main ships when it starts"; exit 0; }
  n=0
  until $SSH -o ConnectTimeout=3 -o BatchMode=yes deploy@127.0.0.1 true 2>/dev/null; do
    n=$((n + 1)); [ $n -lt 60 ] || { echo "vm.sh: VM unreachable over SSH" >&2; exit 1; }; sleep 3
  done
  cd "$ROOT"
  head=$(git rev-parse main)
  say() { echo "$(date '+%F %T') $*"; command -v notify-send > /dev/null && notify-send confire.ai "$*" || true; }
  trap 'say "deploy of $(git rev-parse --short main) FAILED, see $LOG"' EXIT
  if [ "$head" != "$($SSH deploy@127.0.0.1 'cat deployed 2>/dev/null' || true)" ]; then
    echo "$(date '+%F %T') deploying $(git log -1 --oneline main)"
    # updateInstead: a push to the checked-out branch updates the VM's working tree. --force: the VM
    # follows the laptop's main, amended or rebased commits included.
    $SSH deploy@127.0.0.1 git -C confire config receive.denyCurrentBranch updateInstead
    GIT_SSH_COMMAND="$SSH" git push -q --force deploy@127.0.0.1:confire main:main
    $SSH deploy@127.0.0.1 confire/deploy/update.sh
    shipped=app
  fi
  # The site ships when apps/site or its look (packages/brand) changed since the live build (named by sha).
  live=$($SSH deploy@127.0.0.1 'basename "$(readlink site/current)"' 2>/dev/null || true)
  if [ -z "$live" ] || ! git cat-file -e "$live^{commit}" 2>/dev/null || ! git diff --quiet "$live" "$head" -- apps/site packages/brand; then
    # It is built from this working tree, so only when that is main's apps/site exactly.
    if git diff --quiet "$head" -- apps/site packages/brand && [ -z "$(git ls-files -o --exclude-standard apps/site packages/brand)" ]; then
      "$ROOT/deploy/vm.sh" site; shipped="${shipped:+$shipped + }site"
    else
      echo "apps/site here is not main's: site not shipped (vm.sh deploy again from a clean main)"
    fi
  fi
  trap - EXIT
  [ -n "${shipped:-}" ] && say "deployed $(git log -1 --format='%h %s' main) ($shipped)" || echo "up to date"
  ;;
site)
  cd "$ROOT"
  bun run build:site
  tar -C apps/site/dist -czf - . | $SSH deploy@127.0.0.1 "SSH_ORIGINAL_COMMAND=$(git rev-parse --short main) sh confire/deploy/site.sh"
  ;;
ssh) shift; u=${1:-deploy}; [ $# -gt 0 ] && shift; exec $SSH "$u"@127.0.0.1 "$@" ;;
*) echo "usage: $0 create|start|stop|status|deploy|site|ssh [user [cmd…]]" >&2; exit 2 ;;
esac
