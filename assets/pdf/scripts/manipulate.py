"""Combine PDFs and select, crop or rotate their pages."""
import argparse
from pypdf import PdfReader, PdfWriter

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('inputs', nargs='+')
parser.add_argument('-o', '--output', required=True)
parser.add_argument('--pages', help='One-based ordered page numbers for each input, e.g. 3,1')
parser.add_argument('--rotate', type=int, choices=[0, 90, 180, 270], default=0)
parser.add_argument('--crop', nargs=4, type=float, metavar=('LEFT', 'BOTTOM', 'RIGHT', 'TOP'))
args = parser.parse_args()
writer = PdfWriter()
for source in args.inputs:
    reader = PdfReader(source)
    pages = [int(p) for p in args.pages.split(',')] if args.pages else range(1, len(reader.pages) + 1)
    for n in pages:
        if not 1 <= n <= len(reader.pages):
            parser.error(f'Page {n} out of range in {source}')
        page = writer.add_page(reader.pages[n-1])
        page.rotate(args.rotate)
        if args.crop:
            left, bottom, right, top = args.crop
            if left >= right or bottom >= top:
                parser.error('Crop rectangle must have positive area')
            page.cropbox.lower_left = (left, bottom)
            page.cropbox.upper_right = (right, top)
with open(args.output, 'xb') as out:
    writer.write(out)
