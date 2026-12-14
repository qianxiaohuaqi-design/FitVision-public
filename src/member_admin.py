"""Grant non-monetary trial credits to one existing account via the operator console."""
import argparse
import os
from pathlib import Path
from src.services.membership import Membership
from src.services.local_vault import LocalVault


def grant(root: Path, uid: str, points: int, days: int, reference: str):
    if not root.is_absolute() or not (root/"memberships.sqlite3").is_file() or not (root/"public_accounts.sqlite3").is_file():
        raise SystemExit("Use the absolute directory of an initialized hosted pilot")
    if not LocalVault(root/"public_accounts.sqlite3").get_user(uid):
        raise SystemExit("Unknown account ID")
    ledger = Membership.open_ledger(root)
    ledger.grant(uid, points, days, reference)
    return ledger.status(uid)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user-id",required=True)
    parser.add_argument("--points",type=int,required=True)
    parser.add_argument("--days",type=int,required=True)
    parser.add_argument("--reference",required=True)
    args = parser.parse_args()
    result = grant(Path(os.environ["FITVISION_PUBLIC_DATA_DIR"]),args.user_id,args.points,args.days,args.reference)
    print("Available credits",result["points"])
