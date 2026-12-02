#!/bin/bash

set -e

source venv/bin/activate

pip install -r requirements.txt

sudo systemctl restart product-management

sleep 3

sudo systemctl status product-management --no-pager | tail -8

sleep 2

