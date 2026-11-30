"""Enforce one Google identity per Archer account and add privileged mappings.

Revision ID: 20261129_05
Revises: 20261111_04
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261129_05"
down_revision: Union[str, Sequence[str], None] = "20261111_04"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Do not silently discard an older multi-Google linking configuration.
    # An administrator must resolve any such account before this invariant can
    # safely be enforced.
    duplicate = op.get_bind().execute(
        sa.text(
            "SELECT user_id FROM external_identities "
            "WHERE provider = 'google' GROUP BY user_id HAVING COUNT(*) > 1 LIMIT 1"
        )
    ).first()
    if duplicate:
        raise RuntimeError(
            "Cannot enforce one Google identity per Archer account while legacy "
            "multi-identity records exist. Resolve those records through an "
            "administrator-controlled data review before rerunning this migration."
        )

    op.create_index(
        "uq_external_identities_google_user",
        "external_identities",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("provider = 'google'"),
        sqlite_where=sa.text("provider = 'google'"),
    )
    op.create_table(
        "privileged_google_identities",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("issuer", sa.String(length=255), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column("intended_role", sa.String(length=20), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "provider", "issuer", "subject", name="uq_privileged_google_provider_issuer_subject"
        ),
        sa.UniqueConstraint("user_id", name="uq_privileged_google_user"),
    )


def downgrade() -> None:
    op.drop_table("privileged_google_identities")
    op.drop_index("uq_external_identities_google_user", table_name="external_identities")
