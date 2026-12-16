#!/bin/bash
#
# mantis-cr-hub    Mantis CR Ultra Hub web server (dev/web legacy build)
#
# chkconfig: 2345 90 10
# description: Node.js backend serving the Mantis CR Ultra Hub web UI \
#              (ClearCase CR search/diff/VOB-compare tool), built for \
#              a legacy host's Node 10 (glibc 2.12) runtime via Babel \
#              (see dist-server/ and babel.server.config.cjs).
# processname: node
# pidfile: /var/run/mantis-cr-hub.pid
#
# For hosts with systemd instead (RHEL 7+/most modern distros), use
# deploy/mantis-cr-hub.service instead of this script.

# Source function library (gives us `daemon`, `killproc`, `status`, etc.)
. /etc/rc.d/init.d/functions

# Adjust these three to match where Node and the app actually live on
# this host — see deploy/README.md's "레거시 OS(Node 18+을 못 올리는 환경)"
# section for how they were chosen on nana (RHEL 6.4, glibc 2.12):
# Node 10.24.1 is the newest official build that runs there at all, and
# server/ must be the Babel-transpiled dist-server/ output (built
# elsewhere via `npm run build:server-legacy`, not server/ itself).
NODE_BIN=/opt/node-v10/bin/node
APP_DIR=/srv/e-sim
APP_ENTRY=/srv/e-sim/server/index.js
PIDFILE=/var/run/mantis-cr-hub.pid
LOGFILE=/var/log/mantis-cr-hub.log

export NODE_ENV=production
export PORT=3001
export USER_DATA_DIR=/srv/e-sim

start() {
    echo -n "Starting mantis-cr-hub: "
    cd "$APP_DIR" || { echo "FAILED (no $APP_DIR)"; return 1; }
    daemon --pidfile "$PIDFILE" " \
        nohup $NODE_BIN --experimental-worker $APP_ENTRY >> $LOGFILE 2>&1 & \
        echo \$! > $PIDFILE \
    "
    RETVAL=$?
    echo
    return $RETVAL
}

stop() {
    echo -n "Stopping mantis-cr-hub: "
    killproc -p "$PIDFILE" "$NODE_BIN"
    RETVAL=$?
    echo
    [ $RETVAL -eq 0 ] && rm -f "$PIDFILE"
    return $RETVAL
}

case "$1" in
    start)
        start
        ;;
    stop)
        stop
        ;;
    restart)
        stop
        sleep 2
        start
        ;;
    status)
        status -p "$PIDFILE" "$NODE_BIN"
        ;;
    *)
        echo "Usage: $0 {start|stop|restart|status}"
        exit 1
        ;;
esac
exit $?
