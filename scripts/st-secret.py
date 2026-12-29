#!/usr/bin/python3
"""Guarda no cofre de passwords do Linux o login da SmartThings, para a renovação automática.

  python3 scripts/st-secret.py set     pede email e password (correr num terminal normal)
  python3 scripts/st-secret.py clear   apaga-os
  get / check                          usados pelo scripts/st-renew.js
"""
import getpass, json, os, pathlib, sys
import secretstorage

ATTRS = {'service': 'domo-smartthings'}
ROOT = pathlib.Path(__file__).resolve().parent.parent
CONFIG = pathlib.Path(os.environ.get('CONFIG_DIR', ROOT / 'config'))


def main(cmd):
    conn = secretstorage.dbus_init()
    col = secretstorage.get_default_collection(conn)
    if col.is_locked():
        sys.exit(3)                                   # nunca abre o pedido de password do cofre
    items = list(col.search_items(ATTRS))
    if cmd == 'set':
        print('Atenção: o login automático vai contra os termos da SmartThings. A Samsung pode bloquear a conta\n'
              '(a mesma do telemóvel e das TVs), e a password fica guardada neste PC. Ctrl+C para desistir.\n')
        email = input('Email da conta Samsung: ').strip()
        password = getpass.getpass('Password (não aparece no ecrã): ')
        if not email or not password:
            sys.exit('Nada guardado.')
        col.create_item('domo: login SmartThings', ATTRS, json.dumps({'email': email, 'password': password}).encode(), replace=True)
        (CONFIG / 'st-renew.state.json').unlink(missing_ok=True)   # volta a poder tentar
        print('Guardado. Reinicia o domo: systemctl --user restart domo')
    elif cmd == 'clear':
        for it in items:
            it.delete()
        print('Apagado.')
    elif cmd in ('get', 'check'):
        if not items:
            sys.exit(4)
        if cmd == 'get':
            sys.stdout.write(items[0].get_secret().decode())
    else:
        sys.exit(__doc__)


main(sys.argv[1] if len(sys.argv) > 1 else '')
