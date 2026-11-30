"""Add single-use Google identity-management challenges.

Revision ID: 20261111_04
Revises: 20261110_03
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261111_04"
down_revision: Union[str, Sequence[str], None] = "20261110_03"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "external_identity_challenges",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("operation", sa.String(length=32), nullable=False),
        sa.Column("target_identity_id", sa.Integer(), nullable=True),
        sa.Column("state_hash", sa.String(length=64), nullable=False),
        sa.Column("nonce_hash", sa.String(length=64), nullable=False),
        sa.Column("pkce_verifier", sa.String(length=128), nullable=False),
        sa.Column("browser_binding_hash", sa.String(length=64), nullable=False),
        sa.Column("session_fingerprint_hash", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["target_identity_id"], ["external_identities.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("state_hash"),
    )
    op.create_index("ix_external_identity_challenges_user_id", "external_identity_challenges", ["user_id"], unique=False)
    op.create_index("ix_external_identity_challenges_state_hash", "external_identity_challenges", ["state_hash"], unique=True)
    op.create_index("ix_external_identity_challenges_expires_at", "external_identity_challenges", ["expires_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_external_identity_challenges_expires_at", table_name="external_identity_challenges")
    op.drop_index("ix_external_identity_challenges_state_hash", table_name="external_identity_challenges")
    op.drop_index("ix_external_identity_challenges_user_id", table_name="external_identity_challenges")
    op.drop_table("external_identity_challenges")
