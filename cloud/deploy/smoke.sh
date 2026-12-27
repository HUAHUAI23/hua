#!/usr/bin/env bash
# 容器环境冒烟：构建镜像、启动、迁移、等待就绪、跑冒烟、清理。用法：bash cloud/deploy/smoke.sh
# 每次运行使用独立的 compose 项目与镜像标签，不发布端口。失败时把各服务日志留在 cloud/deploy/smoke-logs/。
set -euo pipefail

deploy=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export HUA_SMOKE_RUN="$(date +%Y%m%d%H%M%S)-$$"
project="hua-cloud-smoke-$HUA_SMOKE_RUN"
logs="$deploy/smoke-logs/$HUA_SMOKE_RUN"

compose() {
  docker compose -p "$project" -f "$deploy/compose.yaml" -f "$deploy/compose.smoke.yaml" "$@"
}

docker compose version >/dev/null || { echo '需要 Docker Compose 2.24 或更高版本' >&2; exit 1; }
mkdir -p "$logs"

cleanup() {
  local status=$? service image
  trap '' INT TERM
  set +e
  if ((status != 0)); then
    for service in $(compose config --services); do
      compose logs --no-color --timestamps "$service" >"$logs/$service.log" 2>&1
    done
    compose ps --all >"$logs/containers.txt" 2>&1
    compose ps --all --quiet | xargs -r docker inspect \
      --format '{{.Name}} exit={{.State.ExitCode}} oom_killed={{.State.OOMKilled}}' >>"$logs/containers.txt" 2>&1
  fi
  local label="label=com.docker.compose.project=$project"
  # 中断时 `compose run` 的容器还在运行，`down` 不会删除它，网络删不掉也仍返回 0。
  docker ps --all --quiet --filter "$label" --filter label=com.docker.compose.oneoff=True |
    xargs -r docker rm --force --volumes >>"$logs/compose.log" 2>&1
  compose down --volumes --remove-orphans --timeout 1 >>"$logs/compose.log" 2>&1
  local left
  left=$(docker ps --all --quiet --filter "$label"; docker volume ls --quiet --filter "$label"; docker network ls --quiet --filter "$label")
  if [[ -n $left ]]; then
    echo "清理失败，项目 $project 仍有容器、数据卷或网络" >&2
    status=1
  fi
  for image in local migrate gateway worker; do
    docker image rm "hua-cloud-$image:$HUA_SMOKE_RUN" >/dev/null 2>&1
  done
  if ((status == 0)); then
    rm -rf "$logs"
    rmdir "$deploy/smoke-logs" 2>/dev/null
    echo "冒烟通过，用时 ${SECONDS} 秒"
  else
    echo "冒烟失败（退出码 $status），日志在 $logs" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

step() { echo "== $1（已用 ${SECONDS} 秒）"; }

step '构建镜像'
compose build 2>&1 | tee "$logs/build.log"

step '启动、迁移、用运营命令预检和应用配置并等待就绪'
compose up --detach --wait --wait-timeout 180 2>&1 | tee "$logs/compose.log"

step '主流程'
compose run --rm -T smoke </dev/null 2>&1 | tee "$logs/smoke.log"

step '各容器内存峰值 / 上限（MiB）'
for service in postgres redis storage fakes api gateway worker; do
  compose exec -T "$service" cat /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory.max </dev/null |
    awk -v name="$service" 'NR == 1 { peak = $1 } NR == 2 { printf "%-8s %4.0f / %4.0f\n", name, peak / 1048576, $1 / 1048576 }' ||
    echo "$service 无法读取（需要 cgroup v2）"
done

step '重启服务'
# 冒烟容器用 `@@ stop|start <服务>` 请求停启，自己等到服务停下或就绪后继续。
compose run --rm -T smoke bun smoke.js restart </dev/null 2>&1 | tee "$logs/restart.log" |
  while IFS= read -r line; do
    printf '%s\n' "$line"
    case $line in
      '@@ stop '* | '@@ start '*)
        read -r _ action service <<<"$line"
        # 不用 `compose start`：它会连带重跑 migrate 与 seed，就不是只重启这一个服务了。
        if [[ $action == start ]]; then command=(up --detach --no-deps --no-recreate); else command=(stop); fi
        compose "${command[@]}" "$service" </dev/null >>"$logs/compose.log" 2>&1
        ;;
    esac
  done

step '每日对账'
compose run --rm -T smoke bun --preload /local/fetch.ts reconcile.js </dev/null 2>&1 | tee "$logs/reconcile.log"
