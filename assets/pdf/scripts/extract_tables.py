"""Write one detected table to CSV on stdout."""
import argparse
import csv
import sys
import pdfplumber

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('source')
parser.add_argument('--page', type=int, required=True)
parser.add_argument('--table', type=int, default=1)
args = parser.parse_args()
with pdfplumber.open(args.source) as doc:
    if not 1 <= args.page <= len(doc.pages):
        parser.error('Page out of range')
    tables = doc.pages[args.page - 1].extract_tables()
    if not 1 <= args.table <= len(tables):
        parser.error(f'Found {len(tables)} tables on page {args.page}')
    csv.writer(sys.stdout).writerows(tables[args.table - 1])
