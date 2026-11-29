// Minimal ABIs from Montra's published build (https://montramarkets.xyz/docs/abis/<Contract>.json).

export const montraFactoryAbi = [
  {
    "type": "event",
    "name": "TokenLaunched",
    "inputs": [
      {
        "name": "token",
        "type": "address",
        "indexed": true
      },
      {
        "name": "creator",
        "type": "address",
        "indexed": true
      },
      {
        "name": "poolId",
        "type": "bytes32",
        "indexed": true
      },
      {
        "name": "configId",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "quote",
        "type": "address",
        "indexed": false
      },
      {
        "name": "quoteIsCurrency0",
        "type": "bool",
        "indexed": false
      },
      {
        "name": "supply",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "startTick",
        "type": "int24",
        "indexed": false
      },
      {
        "name": "feeRecipient",
        "type": "address",
        "indexed": false
      },
      {
        "name": "feeLocked",
        "type": "bool",
        "indexed": false
      },
      {
        "name": "firstBuyIn",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "firstBuyOut",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "function",
    "name": "configCount",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "getConfig",
    "inputs": [
      {
        "name": "id",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "cfg",
        "type": "tuple",
        "internalType": "struct LaunchFactory.LaunchConfig",
        "components": [
          {
            "name": "moduleSetId",
            "type": "uint256"
          },
          {
            "name": "quote",
            "type": "address"
          },
          {
            "name": "baseSupply",
            "type": "uint256"
          },
          {
            "name": "tickSpacing",
            "type": "int24"
          },
          {
            "name": "startTick",
            "type": "int24"
          },
          {
            "name": "graduationTicks",
            "type": "uint24"
          },
          {
            "name": "lpLineTicks",
            "type": "uint24"
          },
          {
            "name": "totalFeePips",
            "type": "uint24"
          },
          {
            "name": "totalFeeMinPips",
            "type": "uint24"
          },
          {
            "name": "protocolFeePips",
            "type": "uint24"
          },
          {
            "name": "lpFeePips",
            "type": "uint24"
          },
          {
            "name": "earlyBuyFeeStartPips",
            "type": "uint24"
          },
          {
            "name": "earlyBuyFeeWindow",
            "type": "uint32"
          },
          {
            "name": "liquidityPolicy",
            "type": "address"
          },
          {
            "name": "liquiditySealed",
            "type": "bool"
          },
          {
            "name": "streamDuration",
            "type": "uint32"
          },
          {
            "name": "pushBountyBps",
            "type": "uint16"
          },
          {
            "name": "pushFloor",
            "type": "uint128"
          },
          {
            "name": "enabled",
            "type": "bool"
          },
          {
            "name": "exists",
            "type": "bool"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "launch",
    "inputs": [
      {
        "name": "p",
        "type": "tuple",
        "internalType": "struct LaunchFactory.LaunchParams",
        "components": [
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "metadataURI",
            "type": "string"
          },
          {
            "name": "profile",
            "type": "tuple",
            "internalType": "struct LaunchToken.Profile",
            "components": [
              {
                "name": "logo",
                "type": "string"
              },
              {
                "name": "description",
                "type": "string"
              },
              {
                "name": "socials",
                "type": "tuple",
                "internalType": "struct LaunchToken.Socials",
                "components": [
                  {
                    "name": "telegram",
                    "type": "string"
                  },
                  {
                    "name": "twitter",
                    "type": "string"
                  },
                  {
                    "name": "discord",
                    "type": "string"
                  },
                  {
                    "name": "website",
                    "type": "string"
                  },
                  {
                    "name": "extra",
                    "type": "string"
                  }
                ]
              }
            ]
          },
          {
            "name": "configId",
            "type": "uint256"
          },
          {
            "name": "supply",
            "type": "uint256"
          },
          {
            "name": "salt",
            "type": "bytes32"
          },
          {
            "name": "feeRecipients",
            "type": "address[]"
          },
          {
            "name": "feeShares",
            "type": "uint16[]"
          },
          {
            "name": "firstBuyAmount",
            "type": "uint256"
          },
          {
            "name": "firstBuyMinOut",
            "type": "uint256"
          },
          {
            "name": "permit",
            "type": "tuple",
            "internalType": "struct LaunchFactory.Permit",
            "components": [
              {
                "name": "deadline",
                "type": "uint256"
              },
              {
                "name": "v",
                "type": "uint8"
              },
              {
                "name": "r",
                "type": "bytes32"
              },
              {
                "name": "s",
                "type": "bytes32"
              }
            ]
          }
        ]
      }
    ],
    "outputs": [
      {
        "name": "token",
        "type": "address"
      },
      {
        "name": "poolId",
        "type": "bytes32"
      }
    ],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "launchEnabled",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "launchFee",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view"
  }
] as const;

export const montraTokenAbi = [
  {
    "type": "function",
    "name": "creator",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "getTokenInfo",
    "inputs": [],
    "outputs": [
      {
        "name": "creator_",
        "type": "address"
      },
      {
        "name": "logo_",
        "type": "string"
      },
      {
        "name": "description_",
        "type": "string"
      },
      {
        "name": "socials_",
        "type": "tuple",
        "internalType": "struct LaunchToken.Socials",
        "components": [
          {
            "name": "telegram",
            "type": "string"
          },
          {
            "name": "twitter",
            "type": "string"
          },
          {
            "name": "discord",
            "type": "string"
          },
          {
            "name": "website",
            "type": "string"
          },
          {
            "name": "extra",
            "type": "string"
          }
        ]
      }
    ],
    "stateMutability": "view"
  }
] as const;
